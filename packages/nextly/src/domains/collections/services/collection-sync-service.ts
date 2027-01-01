/**
 * Collection Sync Service
 *
 * Orchestrates the synchronization of code-first collections from `nextly.config.ts`
 * to the database, and generates corresponding Zod validation schemas and
 * TypeScript types.
 *
 * This service is typically called during:
 * - Development server startup (HMR listener)
 * - CLI commands (`nextly sync`, `nextly generate:types`)
 * - Build process (`nextly build`)
 *
 * @module services/collections/collection-sync-service
 * @since 1.0.0
 *
 * @example
 * ```typescript
 * import { CollectionSyncService } from '@nextly/services/collections';
 * import { loadConfig } from 'nextly/cli/utils';
 *
 * // Load config and sync
 * const { config } = await loadConfig();
 * const syncService = new CollectionSyncService(adapter, logger);
 * const result = await syncService.sync(config, {
 *   dialect: 'postgresql',
 *   cwd: process.cwd(),
 * });
 *
 * console.log('Created:', result.sync.created);
 * console.log('Updated:', result.sync.updated);
 * console.log('Unchanged:', result.sync.unchanged);
 * ```
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { generatedLanguages } from "../../../cli/utils/write-generated-types";
import type {
  CollectionAdminOptions,
  CollectionConfig,
} from "../../../collections/config/define-collection";
import type { SanitizedNextlyConfig } from "../../../collections/config/define-config";
import type { FieldConfig } from "../../../collections/fields/types";
import { NextlyError } from "../../../errors/nextly-error";
import type {
  CollectionAdminConfig,
  DynamicCollectionRecord,
} from "../../../schemas/dynamic-collections/types";
import type { Logger } from "../../../services/shared";
import { BaseService } from "../../../shared/base-service";
import {
  generatedTypesFile,
  generatedZodDir,
  retireOldDefaultTypesFile,
} from "../../../shared/lib/generated-output-paths";
import {
  toSingularLabel,
  toPluralLabel,
} from "../../../shared/lib/pluralization";
import type { SupportedDialect } from "../../../types/database";
import { dashboardPinsPresent } from "../../dashboard/dashboard-pins";
import { teardownEntityComponentData } from "../../field-groups/services/teardown-entity-field-group-data";
import {
  deletedEntityIntent,
  flushContentChange,
} from "../../flush-content-change";
import { teardownEntityI18n } from "../../i18n/migration/teardown-entity-i18n";
import { ZodGenerator, TypeGenerator } from "../../schema";
import { busyTableBounds } from "../../schema/busy-table/bounds";
import {
  collectionOwner,
  pluginEntitySources,
} from "../../schema/migrate/plugin/plugin-collection-sources";
// Resolve the versioning config so the CLI `db:sync` path persists it too
// (parity with the boot/HMR registry sync).
import type { OrphansKept } from "../../schema/ownership/orphans-kept";
import { resolveCollectionTableName } from "../../schema/utils/resolve-table-name";
import {
  deleteEntityRegistryRow,
  mediaUsageTablePresent,
  recentItemsPresent,
} from "../../versions/entity-teardown";
import { resolveVersionsConfig } from "../../versions/resolve-config";
import { storedWebhookRecording } from "../../webhooks/builder-webhooks";

import {
  CollectionRegistryService,
  type CodeFirstCollectionConfig,
  type SyncResult,
} from "./collection-registry-service";
import { hasPreviewConfigured } from "./preview-url-resolver";

/**
 * Options for the sync operation.
 */
export interface SyncOptions {
  /**
   * Generate Zod validation schemas.
   * @default false (opt-in: only generate when explicitly requested)
   */
  generateZodSchemas?: boolean;

  /**
   * Generate TypeScript types (to `typescript.outputFile`).
   * @default false (opt-in: only generate when explicitly requested)
   */
  generateTypes?: boolean;

  /**
   * What to do with collections that were removed from code but exist in DB.
   * - 'warn': Log a warning (default)
   * - 'delete': Remove from registry
   * - 'ignore': Do nothing
   * @default 'warn'
   */
  onRemoved?: "warn" | "delete" | "ignore";

  /**
   * Database dialect for schema generation.
   * If not provided, auto-detected from adapter.
   */
  dialect?: SupportedDialect;

  /**
   * Working directory for file generation.
   * @default process.cwd()
   */
  cwd?: string;

  /**
   * Dry run mode - don't write files, just return what would be generated.
   * @default false
   */
  dryRun?: boolean;
}

/**
 * Error found during relationship validation.
 */
export interface RelationshipValidationError {
  /**
   * The collection slug where the invalid relationship was found.
   */
  collection: string;

  /**
   * The field path (supports nested paths like "group.author").
   */
  field: string;

  /**
   * The target collection that was referenced.
   */
  targetCollection: string;

  /**
   * Description of why the relationship is invalid.
   */
  reason: string;
}

/**
 * Warning found during relationship validation.
 */
export interface RelationshipValidationWarning {
  /**
   * The collection slug where the warning was found.
   */
  collection: string;

  /**
   * The field path.
   */
  field: string;

  /**
   * Warning message.
   */
  message: string;
}

/**
 * Result of relationship validation across all collections.
 */
export interface RelationshipValidationResult {
  /**
   * Whether all relationships are valid (no errors).
   */
  valid: boolean;

  /**
   * Errors found during validation.
   * Errors indicate relationships that cannot work (missing target collections).
   */
  errors: RelationshipValidationError[];

  /**
   * Warnings found during validation.
   * Warnings indicate potential issues (e.g., referencing UI-only collections).
   */
  warnings: RelationshipValidationWarning[];
}

/**
 * Comprehensive result of the sync operation.
 */
export interface CollectionSyncResult {
  /**
   * Registry sync result (created/updated/unchanged/errors).
   */
  sync: SyncResult;

  /**
   * Paths to generated Drizzle schema files.
   */
  generatedSchemas: string[];

  /**
   * Paths to generated Zod validation files.
   */
  generatedZodSchemas: string[];

  /**
   * Path to generated TypeScript types file.
   */
  generatedTypesFile?: string;

  /**
   * Collections that were removed from code but exist in DB.
   */
  removedCollections: Array<{ slug: string; tableName: string }>;

  /**
   * Warnings generated during sync.
   */
  warnings: string[];

  /**
   * Duration of the sync operation in milliseconds.
   */
  durationMs: number;
}

/**
 * Extended sync result that includes relationship validation.
 */
export interface CollectionSyncResultWithValidation
  extends CollectionSyncResult {
  /**
   * Relationship validation result.
   */
  relationshipValidation: RelationshipValidationResult;
}

/**
 * The persisted shape of a collection's admin options.
 *
 * One implementation, because this projection is needed on two paths — the
 * ordinary code-first sync and the temporary-collection conversion — and a
 * hand-copied second copy drops whatever its author did not know about. That is
 * not hypothetical: both copies omitted `defaultColumns`, so declaring it
 * type-checked at the config surface and never reached the registry, leaving the
 * admin to auto-select columns as though the setting did not exist.
 *
 * Exported so the projection can be asserted directly rather than only through
 * a sync that needs a database.
 */
/**
 * `admin` keys this projection deliberately does NOT carry, each with the reason it is absent.
 *
 * Every key of `CollectionAdminOptions` must appear either in the object `toPersistedAdmin`
 * returns or here — enforced below, at compile time. That is the point: the list of persisted
 * keys is precisely what has drifted twice already (both conversion paths once omitted
 * `defaultColumns`, and only one of them carried `disableCreate`), and a drop is invisible
 * because the value type-checks at the author's keyboard and simply never arrives.
 *
 * Adding an option to `CollectionAdminOptions` now fails the build until it is classified.
 */
export const ADMIN_KEYS_NOT_PERSISTED = {
  /**
   * Written to the collection's own `description` column instead of into `admin`, so the two
   * authoring paths describe a collection in one place. See `resolveDescription`.
   */
  description: "stored on the collection row rather than under `admin`",
} as const;

/**
 * Re-establish the `admin` type on a value that has lost it.
 *
 * The HMR payload builder holds its config as `unknown`: it reads a module that has been
 * re-imported across a reload, so nothing carries the authored type across that boundary. The
 * projection keeps its precise signature — it is the boundary that decides what may be stored, and
 * widening it to `unknown` would mean every caller could hand it anything.
 *
 * So the narrowing lives here, once, named for what it does. It checks only that the value is an
 * object: the projection reads individual keys and each is optional, so a malformed one yields a
 * projection with undefined fields rather than a throw — the same outcome as an absent `admin`.
 *
 * No assertion is needed after that narrowing: every option on `CollectionAdminOptions` is
 * optional, so a non-null object is already assignable to it.
 */
export function asAdminOptions(
  value: unknown
): CollectionAdminOptions | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  return value;
}

export function toPersistedAdmin(admin: CollectionConfig["admin"]) {
  if (!admin) return undefined;
  return {
    group: admin.group,
    icon: admin.icon,
    hidden: admin.hidden,
    useAsTitle: admin.useAsTitle,
    defaultColumns: admin.defaultColumns,
    isPlugin: admin.isPlugin,
    disableCreate: admin.disableCreate,
    disableDelete: admin.disableDelete,
    // Where the admin opens the collection's entries. Read by the admin from
    // the collection it already has, as `useAsTitle` is; a setting, not a
    // column, so it leaves the schema hash alone.
    opensIn: admin.opensIn,
    // The field those entries open on where several could be; read the same
    // way, and a setting too.
    mainField: admin.mainField,
    // Sidebar placement. Both are read by `DynamicCollectionNav`, which takes its collections
    // from the persisted registry — so omitting them here meant a code-first collection could
    // set them, type-check, and still sort by the default.
    order: admin.order,
    sidebarGroup: admin.sidebarGroup,
    pagination: admin.pagination
      ? {
          defaultLimit: admin.pagination.defaultLimit,
          limits: admin.pagination.limits,
        }
      : undefined,
    // The preview declaration minus the part no column can hold. `url` is a function of the
    // entry, so what is stored is the ANSWER to the only question the admin asks of it — is
    // there a preview here — plus the two presentation options the button needs to render.
    // The URL itself depends on the entry and is resolved per request instead.
    preview: admin.preview
      ? {
          hasPreview: hasPreviewConfigured(admin.preview),
          label: admin.preview.label,
          openInNewTab: admin.preview.openInNewTab,
        }
      : undefined,
    // Include custom components for plugins (e.g., custom Edit views)
    components: admin.components,
  };
}

/**
 * Every `admin` option is either persisted or explicitly excluded — checked by the compiler.
 *
 * A plain assertion the checker EVALUATES, rather than a suppression: when
 * `CollectionAdminOptions` gains a key that is in neither set, `UnclassifiedAdminKey` stops
 * being `never` and this line fails with the offending key names in the error text.
 */
type UnclassifiedAdminKey = Exclude<
  keyof CollectionAdminOptions,
  | keyof NonNullable<ReturnType<typeof toPersistedAdmin>>
  | keyof typeof ADMIN_KEYS_NOT_PERSISTED
>;
const _everyAdminKeyIsClassified: UnclassifiedAdminKey extends never
  ? true
  : [
      "unclassified admin key(s) — persist them or list a reason",
      UnclassifiedAdminKey,
    ] = true;
void _everyAdminKeyIsClassified;

/**
 * Everything this projection returns is a field the registry actually stores.
 *
 * The companion to the check above, and it has to be its own assertion because the two run in
 * opposite directions. That one is computed from what the projection RETURNS, so it catches a
 * key the persisted shape declares and the projection drops — which is how `order` and
 * `sidebarGroup` were being lost. Basing it on `CollectionAdminConfig` instead would certify
 * those as handled simply because the column type mentions them.
 *
 * This one is the reverse: every key the projection emits must exist on `CollectionAdminConfig`.
 * Assignability alone does not give it, since a structural check permits extra properties — so a
 * key could be marked "persisted" by the check above merely by being returned, while the column's
 * type never described it and nothing could read it back with types.
 */
type UnstorableProjectedKey = Exclude<
  keyof NonNullable<ReturnType<typeof toPersistedAdmin>>,
  keyof CollectionAdminConfig
>;
const _everyProjectedKeyIsStorable: UnstorableProjectedKey extends never
  ? true
  : [
      "projected key(s) absent from CollectionAdminConfig — declare them or stop returning them",
      UnstorableProjectedKey,
    ] = true;
void _everyProjectedKeyIsStorable;

/**
 * The description a collection is stored with.
 *
 * `admin.description` and the top-level `description` are two spellings of one thing — help text
 * under the collection title — and only the second has a column. Resolved in ONE place so the two
 * sync paths cannot disagree about which wins.
 *
 * The top-level field takes precedence: it is the documented home, so an author who sets both is
 * most plausibly migrating from the `admin` spelling and expects the explicit field to win.
 */
export function resolveDescription(config: {
  description?: string;
  admin?: unknown;
}): string | undefined {
  if (config.description !== undefined) return config.description;

  // `admin` is narrowed here rather than required as a typed shape, because one of the callers
  // holds it as `unknown`: the HMR payload builder reads a config that has crossed a module
  // reload and does not carry its type. Narrowing in the single resolver keeps that seam honest
  // without a cast at the call site, and without every caller repeating the check.
  if (typeof config.admin !== "object" || config.admin === null)
    return undefined;
  const description = (config.admin as { description?: unknown }).description;
  return typeof description === "string" ? description : undefined;
}

/**
 * The subset of a code-first collection config the registry sync reads.
 *
 * Structural rather than `CollectionConfig`, because the HMR reload reads a
 * config that has crossed a module reload and carries loose types; the field
 * list keeps whatever element type the caller holds.
 */
export interface CodeFirstCollectionSource<TField> {
  slug: string;
  labels?: { singular?: string; plural?: string };
  fields?: TField[];
  description?: string;
  admin?: unknown;
  dbName?: string;
  timestamps?: boolean;
  status?: boolean;
  localized?: boolean;
  versions?: Parameters<typeof resolveVersionsConfig>[0];
  revalidate?: CodeFirstCollectionConfig["revalidate"];
  webhooks?: Parameters<typeof storedWebhookRecording>[0];
  db?: CodeFirstCollectionConfig["db"];
}

/**
 * The registry-sync payload for one code-first collection.
 *
 * The one projection boot, HMR reload and `db:sync` all build their payload
 * with, so a config option cannot reach the registry on one route and be
 * dropped on another — which is how per-route copies of this mapping had come
 * to disagree about webhooks, labels and table names. Each value is either
 * stored on the registry row or, for `db`, published in memory by the sync.
 */
export function toCodeFirstCollectionConfig<TField>(
  collection: CodeFirstCollectionSource<TField>,
  /**
   * Who declares it: the app (`code`), or the plugin it belongs to (`plugin:<name>`, by
   * `collectionOwner`). Required, so no route leaves it out: the sync takes a row for the
   * owner its payload declares, so a plugin's collection sent without one would be recorded as the
   * app's own.
   */
  owner:
    | NonNullable<CodeFirstCollectionConfig["source"]>
    | {
        source: NonNullable<CodeFirstCollectionConfig["source"]>;
        yieldsToBuilder?: true;
      }
): Omit<CodeFirstCollectionConfig, "fields"> & { fields: TField[] } {
  return {
    slug: collection.slug,
    labels: {
      singular: collection.labels?.singular ?? collection.slug,
      plural: collection.labels?.plural ?? `${collection.slug}s`,
    },
    fields: collection.fields ?? [],
    description: resolveDescription(collection),
    // The physical table the schema pipeline creates for this collection,
    // from the one resolver every route uses. Left to the registry, an absent
    // `dbName` was derived with a normalisation of its own that collapses runs
    // of `-` and `_` and trims them at the ends, so a slug such as `a__b`
    // pointed the registry row at `dc_a_b` while the table was `dc_a__b`.
    tableName: resolveCollectionTableName(collection.slug, collection.dbName),
    // The documented default stated here rather than left undefined: an update
    // reads undefined as "leave the stored value", so a config that stopped
    // saying `timestamps: false` would otherwise keep the old value.
    timestamps: collection.timestamps ?? true,
    // One decision about what `admin` may contain, applied wherever a
    // collection reaches the registry; a function-valued option such as
    // `preview.url` never reaches the stored JSON.
    admin: toPersistedAdmin(asAdminOptions(collection.admin)),
    ...(typeof owner === "string" ? { source: owner } : owner),
    status: collection.status === true,
    localized: collection.localized === true,
    // `status: true` alone aliases to a versioned config, so both are read.
    versions: resolveVersionsConfig(collection.versions, collection.status),
    // The authored `{ tags?, disable? }` shape is stored as written.
    revalidate: collection.revalidate,
    // Mirrors the recording opt-out onto the row, so anything reading the row
    // sees it, not only the in-process policy.
    webhooks: storedWebhookRecording(collection.webhooks),
    db: collection.db,
  };
}

/**
 * Orchestrates synchronization of code-first collections.
 *
 * This service coordinates between:
 * - Config loader (loads nextly.config.ts)
 * - Collection Registry (syncs with database)
 * - Schema generators (Zod, TypeScript)
 *
 * @extends BaseService - Provides adapter access and logging
 */
export class CollectionSyncService extends BaseService {
  private readonly registry: CollectionRegistryService;

  constructor(adapter: DrizzleAdapter, logger: Logger) {
    super(adapter, logger);
    this.registry = new CollectionRegistryService(adapter, logger);
  }

  /**
   * Sync code-first collections from config to database and generate files.
   *
   * This is the main entry point for collection synchronization.
   * It performs the following steps:
   *
   * 1. Convert CollectionConfig[] to CodeFirstCollectionConfig[]
   * 2. Sync to database via CollectionRegistryService
   * 3. Detect removed collections (in DB but not in code)
   * 4. Generate Zod schemas for created/updated collections
   * 5. Generate TypeScript types for all collections
   * 6. Return comprehensive result with all generated files
   *
   * @param config - The loaded nextly.config.ts configuration
   * @param options - Sync options
   * @returns Comprehensive sync result
   *
   * @example
   * ```typescript
   * const result = await syncService.sync(config, {
   *   dialect: 'postgresql',
   *   generateZodSchemas: true,
   *   generateTypes: true,
   * });
   *
   * if (result.sync.errors.length > 0) {
   *   console.error('Sync errors:', result.sync.errors);
   * }
   *
   * console.log('Generated schemas:', result.generatedSchemas);
   * ```
   */
  async sync(
    config: SanitizedNextlyConfig,
    options: SyncOptions = {}
  ): Promise<CollectionSyncResult> {
    const startTime = Date.now();

    const opts = {
      generateZodSchemas: options.generateZodSchemas ?? false,
      generateTypes: options.generateTypes ?? false,
      onRemoved: options.onRemoved ?? "warn",
      dialect: options.dialect ?? this.detectDialect(),
      cwd: options.cwd ?? process.cwd(),
      dryRun: options.dryRun ?? false,
    };

    this.logger.info("Starting collection sync", {
      collectionCount: config.collections.length,
      dialect: opts.dialect,
      dryRun: opts.dryRun,
    });

    const result: CollectionSyncResult = {
      sync: { created: [], updated: [], unchanged: [], errors: [] },
      generatedSchemas: [],
      generatedZodSchemas: [],
      generatedTypesFile: undefined,
      removedCollections: [],
      warnings: [],
      durationMs: 0,
    };

    try {
      const codeFirstConfigs = this.convertToCodeFirstConfigs(config);

      result.sync =
        await this.registry.syncCodeFirstCollections(codeFirstConfigs);

      result.removedCollections = await this.detectRemovedCollections(
        config.collections
      );

      if (result.removedCollections.length > 0) {
        const deletedSlugs = await this.handleRemovedCollections(
          result.removedCollections,
          opts.onRemoved,
          result.warnings
        );
        if (deletedSlugs.size > 0) {
          result.removedCollections = result.removedCollections.filter(
            r => !deletedSlugs.has(r.slug)
          );
        }
      }

      const generated = await this.generateFiles(config, result.sync, opts);
      result.generatedZodSchemas = generated.zodSchemas;
      result.generatedTypesFile = generated.typesFile;

      result.durationMs = Date.now() - startTime;

      this.logger.info("Collection sync completed", {
        created: result.sync.created.length,
        updated: result.sync.updated.length,
        unchanged: result.sync.unchanged.length,
        errors: result.sync.errors.length,
        removedCollections: result.removedCollections.length,
        generatedSchemas: result.generatedSchemas.length,
        generatedZodSchemas: result.generatedZodSchemas.length,
        generatedTypesFile: !!result.generatedTypesFile,
        durationMs: result.durationMs,
      });

      return result;
    } catch (error) {
      result.durationMs = Date.now() - startTime;

      this.logger.error("Collection sync failed", {
        error: error instanceof Error ? error.message : String(error),
        durationMs: result.durationMs,
      });

      throw error;
    }
  }

  /**
   * The files a sync generates (`--schemas`' Zod schemas, `--types`' types file) once its registry
   * step has said which collections it created or updated: written, or with `opts.dryRun` only
   * named. Returns their paths.
   */
  private async generateFiles(
    config: SanitizedNextlyConfig,
    sync: Pick<SyncResult, "created" | "updated">,
    opts: {
      generateZodSchemas: boolean;
      generateTypes: boolean;
      cwd: string;
      dryRun: boolean;
    }
  ): Promise<{ zodSchemas: string[]; typesFile: string | undefined }> {
    const changedSlugs = new Set([...sync.created, ...sync.updated]);

    // Drizzle `.ts` schema generation was removed: nothing imports the
    // generated files (the runtime builds its Drizzle table from
    // dynamic_collections metadata via generateRuntimeSchema), so they
    // were orphan output. `result.generatedSchemas` stays an empty array
    // for backward compatibility with consumers that read it.
    // The same folder generateZodSchemas writes to, fitted to the app's layout.
    const zodDir = generatedZodDir(opts.cwd, config.db.schemasDir);
    const missingZodCollections = config.collections.filter(c => {
      const zodPath = join(zodDir, `${c.slug}.zod.ts`);
      return !existsSync(zodPath);
    });

    const collectionsForZodGen = [
      ...config.collections.filter(c => changedSlugs.has(c.slug)),
      ...missingZodCollections.filter(c => !changedSlugs.has(c.slug)),
    ];

    let zodSchemas: string[] = [];
    if (opts.generateZodSchemas && collectionsForZodGen.length > 0) {
      zodSchemas = await this.generateZodSchemas(
        collectionsForZodGen,
        config.db.schemasDir,
        opts
      );
    }

    let typesFile: string | undefined;
    if (
      opts.generateTypes &&
      (changedSlugs.size > 0 || config.collections.length > 0)
    ) {
      typesFile = await this.generateTypeScriptTypes(
        config,
        config.collections,
        config.typescript.outputFile,
        opts
      );
    }
    return { zodSchemas, typesFile };
  }

  /**
   * What `syncWithValidation` would do, reading the registry and writing nothing: the collections
   * its registry step would create and update, as that step decides them, and the files it would
   * generate for them. `registryPresent: false` answers for a registry the sync is about to create.
   */
  async planSync(
    config: SanitizedNextlyConfig,
    options: Pick<
      SyncOptions,
      "generateZodSchemas" | "generateTypes" | "cwd"
    > & {
      registryPresent?: boolean;
    } = {}
  ): Promise<{
    sync: Pick<SyncResult, "created" | "updated" | "unchanged">;
    generatedFiles: string[];
  }> {
    const sync = await this.registry.planCodeFirstCollections(
      this.convertToCodeFirstConfigs(config),
      { registryPresent: options.registryPresent }
    );
    const generated = await this.generateFiles(config, sync, {
      generateZodSchemas: options.generateZodSchemas ?? false,
      generateTypes: options.generateTypes ?? false,
      cwd: options.cwd ?? process.cwd(),
      dryRun: true,
    });
    return {
      sync,
      generatedFiles: [
        ...generated.zodSchemas,
        ...(generated.typesFile === undefined ? [] : [generated.typesFile]),
      ],
    };
  }

  /**
   * Detect collections that exist in the database but are not in code.
   *
   * These are collections that were previously synced from code but have
   * since been removed from the config file.
   *
   * @param codeCollections - Collections defined in code
   * @returns Array of slugs for removed collections
   */
  async detectRemovedCollections(
    codeCollections: CollectionConfig[]
  ): Promise<Array<{ slug: string; tableName: string }>> {
    const dbCollections = await this.registry.getAllCollections({
      source: "code",
    });

    const codeSlugs = new Set(codeCollections.map(c => c.slug));

    return dbCollections
      .filter(c => !codeSlugs.has(c.slug))
      .map(c => ({ slug: c.slug, tableName: c.tableName }));
  }

  /**
   * Generate only TypeScript types without syncing.
   *
   * Useful for regenerating types without database sync.
   *
   * @param config - The loaded config
   * @param options - Generation options
   * @returns Path to generated types file
   */
  async generateTypesOnly(
    config: SanitizedNextlyConfig,
    options: Pick<SyncOptions, "cwd" | "dryRun"> = {}
  ): Promise<string | undefined> {
    const opts = {
      cwd: options.cwd ?? process.cwd(),
      dryRun: options.dryRun ?? false,
      dialect: this.detectDialect(),
    };

    return this.generateTypeScriptTypes(
      config,
      config.collections,
      config.typescript.outputFile,
      opts
    );
  }

  /**
   * Validate all relationship references across collections.
   *
   * This method performs a two-pass validation:
   * 1. Collect all collection slugs (code-first + existing in DB)
   * 2. Validate all relationship and upload fields point to existing collections
   *
   * @param configs - Collection configurations to validate
   * @returns Validation result with errors and warnings
   *
   * @example
   * ```typescript
   * const validation = await syncService.validateRelationships(config.collections);
   *
   * if (!validation.valid) {
   *   console.error('Invalid relationships:', validation.errors);
   *   throw new Error('Cannot sync: invalid relationship references');
   * }
   *
   * if (validation.warnings.length > 0) {
   *   console.warn('Relationship warnings:', validation.warnings);
   * }
   * ```
   */
  async validateRelationships(
    configs: CollectionConfig[]
  ): Promise<RelationshipValidationResult> {
    const result: RelationshipValidationResult = {
      valid: true,
      errors: [],
      warnings: [],
    };

    const codeFirstSlugs = new Set(configs.map(c => c.slug));

    const existingCollections = await this.registry.listCollections({});
    const existingSlugs = new Set(existingCollections.data.map(c => c.slug));

    // Built-in system collections that are always valid relationship targets.
    // These exist as system tables, not in dynamic_collections, so they won't
    // appear in codeFirstSlugs or existingSlugs but are valid for relationTo.
    const builtInSlugs = ["media", "users"];

    const allSlugs = new Set([
      ...codeFirstSlugs,
      ...existingSlugs,
      ...builtInSlugs,
    ]);

    const uiOnlySlugs = new Set(
      [...existingSlugs].filter(slug => !codeFirstSlugs.has(slug))
    );

    this.logger.debug("Validating relationships", {
      codeFirstCount: codeFirstSlugs.size,
      existingCount: existingSlugs.size,
      uiOnlyCount: uiOnlySlugs.size,
    });

    for (const config of configs) {
      this.validateCollectionRelationships(
        config,
        allSlugs,
        uiOnlySlugs,
        result
      );
    }

    result.valid = result.errors.length === 0;

    if (!result.valid) {
      this.logger.warn("Relationship validation failed", {
        errorCount: result.errors.length,
        warningCount: result.warnings.length,
      });
    }

    return result;
  }

  /**
   * Sync code-first collections with relationship validation.
   *
   * This method performs relationship validation before syncing.
   * Validation errors are logged but do not prevent sync (to allow forward references).
   *
   * @param config - The loaded nextly.config.ts configuration
   * @param options - Sync options
   * @returns Sync result with relationship validation included
   *
   * @example
   * ```typescript
   * const result = await syncService.syncWithValidation(config);
   *
   * if (!result.relationshipValidation.valid) {
   *   console.warn('Relationship issues:', result.relationshipValidation.errors);
   * }
   *
   * console.log('Sync completed:', result.sync.created.length, 'collections created');
   * ```
   */
  async syncWithValidation(
    config: SanitizedNextlyConfig,
    options: SyncOptions = {}
  ): Promise<CollectionSyncResultWithValidation> {
    const relationshipValidation = await this.validateRelationships(
      config.collections
    );

    if (!relationshipValidation.valid) {
      // Log errors but don't prevent sync (allow forward references)
      this.logger.warn("Relationship validation errors detected", {
        errorCount: relationshipValidation.errors.length,
        errors: relationshipValidation.errors,
      });
    }

    if (relationshipValidation.warnings.length > 0) {
      this.logger.warn("Relationship warnings detected", {
        warningCount: relationshipValidation.warnings.length,
        warnings: relationshipValidation.warnings,
      });
    }

    const syncResult = await this.sync(config, options);

    return {
      ...syncResult,
      relationshipValidation,
    };
  }

  private validateCollectionRelationships(
    config: CollectionConfig,
    allSlugs: Set<string>,
    uiOnlySlugs: Set<string>,
    result: RelationshipValidationResult
  ): void {
    const processFields = (fields: FieldConfig[], path: string = ""): void => {
      for (const field of fields) {
        // Layout fields (tabs, collapsible, row, ui) don't have a name
        const fieldName = "name" in field ? (field.name as string) : undefined;
        const fieldPath = fieldName
          ? path
            ? `${path}.${fieldName}`
            : fieldName
          : path;

        if (field.type === "relationship" || field.type === "upload") {
          const relationTo = (field as { relationTo?: string | string[] })
            .relationTo;

          if (relationTo) {
            const targets = Array.isArray(relationTo)
              ? relationTo
              : [relationTo];

            for (const target of targets) {
              if (!allSlugs.has(target)) {
                result.errors.push({
                  collection: config.slug,
                  field: fieldPath || "(root)",
                  targetCollection: target,
                  reason: `Target collection '${target}' does not exist`,
                });
              } else if (uiOnlySlugs.has(target)) {
                // Target exists but is UI-only (could be deleted/modified via Admin UI)
                result.warnings.push({
                  collection: config.slug,
                  field: fieldPath || "(root)",
                  message: `Relationship targets UI collection '${target}' which may be modified or deleted via Admin UI. Consider using code-first for stable references.`,
                });
              }
            }
          }
        }

        if ("fields" in field && Array.isArray(field.fields)) {
          processFields(field.fields as FieldConfig[], fieldPath);
        }
      }
    };

    processFields(config.fields);
  }

  private convertToCodeFirstConfigs(
    config: Pick<SanitizedNextlyConfig, "collections" | "plugins">
  ): CodeFirstCollectionConfig[] {
    // The shared projection boot and HMR reload use too, with the origin they give each
    // collection: a plugin's is the plugin's, any other the app's own.
    const sources = pluginEntitySources(config.plugins ?? []);
    return config.collections.map(collection =>
      toCodeFirstCollectionConfig(
        collection,
        collectionOwner(sources, collection.slug)
      )
    );
  }

  /**
   * What removing the collections `removed` from the code leaves, since something else still uses
   * it: asked by the removal, and before it by the consent, which lists only what goes.
   */
  async keptOf(removed: readonly { slug: string }[]): Promise<OrphansKept> {
    if (removed.length === 0) return { tables: [], orphans: new Set() };
    // Loaded where a sync removes: everything that holds this service would load it too.
    const { tablesOrphansKeep } = await import(
      "../../schema/ownership/orphans-kept"
    );
    const slugs = new Set(removed.map(({ slug }) => slug));
    return tablesOrphansKeep({
      adapter: this.adapter,
      logger: this.logger,
      orphans: (
        await this.registry.getAllCollections({ source: "code" })
      ).filter(({ slug }) => slugs.has(slug)),
      strays: [],
    });
  }

  private async handleRemovedCollections(
    removed: Array<{ slug: string; tableName: string }>,
    action: "warn" | "delete" | "ignore",
    warnings: string[]
  ): Promise<Set<string>> {
    const deletedSlugs = new Set<string>();

    switch (action) {
      case "warn":
        for (const { slug } of removed) {
          const warning = `Collection "${slug}" exists in database but was removed from code. Run with --remove-orphaned to delete.`;
          warnings.push(warning);
          this.logger.warn(warning);
        }
        break;

      case "delete": {
        // Read before anything is deleted, so a bound outside its range is refused with nothing
        // changed.
        const bounds = busyTableBounds({ env: process.env });
        const change = "the removal of orphaned collections";
        // What a busy-table report names as done before the drop that stopped.
        const applied: string[] = [];
        const kept = await this.keptOf(removed);
        for (const { slug, tableName } of removed) {
          // Something registered still uses its table: it stays whole (`tablesOrphansKeep`).
          if (kept.orphans.has(slug)) continue;
          try {
            // Sweep the entity's dependent data BEFORE anything else. Embedded component
            // instances point back by a plain string with no FK, and the `_locales`
            // companion holds an FK to `<main>.id` — so the main drop below cascades
            // nothing onto the former and is rejected by the latter on MySQL. Doing this
            // first also means a failure leaves the registry row intact, so the orphan is
            // detected again on the next sync instead of being silently lost; the table's own
            // drop comes before the registry delete for the same reason.
            await teardownEntityComponentData({
              adapter: this.adapter,
              parentTable: tableName,
            });
            await teardownEntityI18n({
              kind: "collection",
              adapter: this.adapter,
              slug,
              tableName,
              keepsTable: kept.tables.some(
                ({ table }) => table === `${tableName}_locales`
              ),
            });

            // The table is dropped before the registry entry is deleted: a drop that stops (a
            // busy table whose tries ran out, say) leaves the entry, so the next sync still finds
            // the orphan and drops it then. Deleted first, the entry would be gone and the table
            // with it out of every later sync's sight.
            const capabilities = this.adapter.getCapabilities();
            const q = capabilities.dialect === "mysql" ? "`" : '"';
            const sql =
              capabilities.dialect === "postgresql"
                ? `DROP TABLE IF EXISTS ${q}${tableName}${q} CASCADE`
                : `DROP TABLE IF EXISTS ${q}${tableName}${q}`;
            // The drop waits for a table another session is using in tries on one connection,
            // bounded by `NEXTLY_LOCK_TIMEOUT` / `NEXTLY_LOCK_TIMEOUT_TOTAL`, each try's notice
            // through the logger's warning; one that stays busy throws `NEXTLY_TABLE_BUSY`,
            // naming what this pass did before it.
            // What expires the collection's cached reads, read from its registry row while the
            // row is there; best effort, as the registry's own delete reads it again below.
            const dropIntent = await this.registry
              .getCollection(slug)
              .then(record =>
                deletedEntityIntent("collection", slug, record.revalidate)
              )
              .catch(() => undefined);
            // Loaded here, not at the top: the tries' engine is needed only once a drop is sent,
            // and every path that imports this service would otherwise load it too.
            const { runStatementsInTries } = await import(
              "../../schema/busy-table/run-on-session"
            );
            applied.push(
              ...(await runStatementsInTries(this.adapter, [sql], {
                change,
                bounds,
                notify: line => this.logger.warn(line),
                appliedBefore: applied,
                name: () => `the drop of table ${JSON.stringify(tableName)}`,
              }))
            );
            // Its cached reads point at a table that is gone: expired as soon as the drop has
            // run, whatever the registry delete below then does.
            await this.afterCommit(() =>
              flushContentChange(
                dropIntent,
                this.logger,
                "an orphaned collection's table was dropped"
              )
            );

            // Delete from registry directly via raw query to avoid
            // re-fetch issues with getCollection/updateCollection. The
            // collection's autosaves and version pins go after it in the same
            // transaction, as the registry's own delete does: see
            // `deleteEntityRegistryRow`.
            // Asked before the transaction opens: see `DashboardTables`.
            const tables = {
              dashboardPinsPresent: await dashboardPinsPresent(this.adapter),
              mediaUsagePresent: await mediaUsageTablePresent(this.adapter),
              recentItemsPresent: await recentItemsPresent(this.adapter),
            };
            const { expire } = await this.adapter.transaction(tx =>
              deleteEntityRegistryRow(
                tx,
                "collection",
                slug,
                tables,
                this.adapter.getCapabilities().dialect
              )
            );
            // Expired above once the table was dropped; here only where its setting could not be
            // read then.
            if (dropIntent === undefined) {
              await this.afterCommit(() =>
                flushContentChange(
                  expire,
                  this.logger,
                  "an orphaned collection was deleted"
                )
              );
            }

            applied.push(
              `${change}: the registry entry of collection ${JSON.stringify(slug)}`
            );

            deletedSlugs.add(slug);
            this.logger.info(
              `Deleted orphaned collection: ${slug} (table: ${tableName})`
            );
          } catch (error) {
            // A table that stayed busy past its tries stops the sync, rather than being kept as
            // one more warning the run then passes over.
            if (NextlyError.isCode(error, "NEXTLY_TABLE_BUSY")) throw error;
            const warning = `Failed to delete collection "${slug}": ${error instanceof Error ? error.message : String(error)}`;
            warnings.push(warning);
            this.logger.error(warning);
          }
        }
        break;
      }

      case "ignore":
        break;
    }

    return deletedSlugs;
  }

  private detectDialect(): SupportedDialect {
    const capabilities = this.adapter.getCapabilities();
    return capabilities.dialect;
  }

  /**
   * Generate Zod validation schema files for collections.
   */
  // eslint-disable-next-line @typescript-eslint/require-await
  private async generateZodSchemas(
    collections: CollectionConfig[],
    schemasDir: string,
    opts: { cwd: string; dryRun: boolean }
  ): Promise<string[]> {
    if (collections.length === 0) {
      return [];
    }

    const generator = new ZodGenerator();
    const generatedFiles: string[] = [];

    const records = this.convertToRecords(collections);

    const schemas = generator.generateAllSchemas(records);

    const indexFile = generator.generateIndexFile(records);

    // schemasDir/zod, fitted to the app's layout as every generator fits it.
    const outputDir = generatedZodDir(opts.cwd, schemasDir);

    if (!opts.dryRun) {
      if (!existsSync(outputDir)) {
        mkdirSync(outputDir, { recursive: true });
      }

      for (const schema of schemas) {
        const filePath = join(outputDir, schema.filename);
        writeFileSync(filePath, schema.code, "utf-8");
        generatedFiles.push(filePath);
        this.logger.debug(`Generated Zod schema: ${filePath}`);
      }

      const indexPath = join(outputDir, indexFile.filename);
      writeFileSync(indexPath, indexFile.code, "utf-8");
      generatedFiles.push(indexPath);
      this.logger.debug(`Generated Zod index: ${indexPath}`);
    } else {
      for (const schema of schemas) {
        generatedFiles.push(join(outputDir, schema.filename));
      }
      generatedFiles.push(join(outputDir, indexFile.filename));
    }

    return generatedFiles;
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  private async generateTypeScriptTypes(
    config: Pick<SanitizedNextlyConfig, "localization" | "typescript">,
    collections: CollectionConfig[],
    outputFile: string,
    opts: { cwd: string; dryRun: boolean }
  ): Promise<string | undefined> {
    if (collections.length === 0) {
      return undefined;
    }

    // The languages the configuration locks, as every writer of the types file lists them, and
    // the `declare module "nextly"` block only where `typescript.declare` asks for it, as
    // `generate:types` and `build` write it: a sync must not bring back a block the app opted out
    // of.
    const generator = new TypeGenerator({
      ...generatedLanguages(config),
      generateModuleAugmentation: config.typescript.declare,
    });

    // Convert to DynamicCollectionRecord format for generator
    const records = this.convertToRecords(collections);

    // Generate types file
    const typesFile = generator.generateTypesFile(records);

    // Resolve output path
    // Fitted to the app's layout, as `generate:types` writes it.
    const outputPath = generatedTypesFile(opts.cwd, outputFile);

    if (!opts.dryRun) {
      // Ensure directory exists
      const dir = dirname(outputPath);
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
      }

      // Write types file
      writeFileSync(outputPath, typesFile.code, "utf-8");
      this.logger.debug(`Generated types: ${outputPath}`);

      // The same notices `generate:types` gives, after the new file exists,
      // so a sync in an app with the old default's file says what to do
      // about it rather than leaving two declarations to clash unnoticed.
      for (const notice of retireOldDefaultTypesFile(opts.cwd, outputFile)) {
        this.logger.warn(notice);
      }
    }

    return outputPath;
  }

  /**
   * Convert CollectionConfig to DynamicCollectionRecord format for generators.
   *
   * Creates a minimal record with fields needed for code generation.
   */
  private convertToRecords(
    collections: CollectionConfig[]
  ): DynamicCollectionRecord[] {
    return collections.map(config => {
      // Use dc_ prefix for table names (same as dynamic collections)
      const baseTableName = config.dbName ?? config.slug.replace(/-/g, "_");
      const tableName = baseTableName.startsWith("dc_")
        ? baseTableName
        : `dc_${baseTableName}`;

      return {
        id: `temp-${config.slug}`,
        slug: config.slug,
        labels: {
          singular: config.labels?.singular ?? toSingularLabel(config.slug),
          plural: config.labels?.plural ?? toPluralLabel(config.slug),
        },
        tableName,
        description: resolveDescription(config),
        fields: config.fields,
        timestamps: config.timestamps ?? true,
        // Why: status from defineCollection() input if present, otherwise false.
        // Code-first authors opt in by setting `status: true` on the config.
        status: (config as { status?: boolean }).status === true,
        // Collection-level i18n master switch (mirrors `status`).
        localized: (config as { localized?: boolean }).localized === true,
        admin: toPersistedAdmin(config.admin),
        source: "code",
        locked: true,
        schemaHash: "",
        schemaVersion: 1,
        migrationStatus: "pending",
        createdAt: new Date(),
        updatedAt: new Date(),
      };
    });
  }
}
