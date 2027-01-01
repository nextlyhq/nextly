import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
// The transaction a write that must not outlive a collection holds its row in.
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import type { FieldDefinition } from "@nextly/schemas/dynamic-collections";

import { toDbError } from "../../../database/errors";
// PR 4 migration: switched DB error mapping from the legacy
// mapDbErrorToServiceError helper to NextlyError.fromDatabaseError. The
// public method return shape (MetadataServiceResult) is preserved because
// out-of-scope callers (CollectionService orchestrator, dynamic-collections)
// still consume the result tuple; only the internal error mapping changed.
import type { PermissionSeedService } from "../../../domains/auth/services/permission-seed-service";
import { NextlyError, isProgrammerError } from "../../../errors";
import { errorEnvelopeFields } from "../../../errors/from-service-envelope";
import type { UiSchemaEntity } from "../../../schemas/_zod/ui-schema";
import type { StoredHookConfig } from "../../../schemas/dynamic-collections/types";
import type { CollectionFileManager } from "../../../services/collection-file-manager";
import { assertGlobalResourceSlugAvailable } from "../../../services/lib/resource-slug-guard";
import type { Logger } from "../../../services/shared";
import { assertAddressAllowed } from "../../../shared/address-rule";
import { BaseService } from "../../../shared/base-service";
import { runReadsInTransaction } from "../../../shared/lib/read-transaction-scope";
import type { SupportedDialect } from "../../../types/database";
import type { DynamicCollectionService } from "../../dynamic-collections";
import { clearRegistryRowCache } from "../../dynamic-collections/services/collection-row-cache";
import type { UnregisteredCollectionRow } from "../../dynamic-collections/services/dynamic-collection-registry-service";
import type { CollectionArtifacts } from "../../dynamic-collections/services/dynamic-collection-service";
import { judgeFieldGroupCopies } from "../../field-groups/field-group-fields-read-only";
import { teardownEntityComponentData } from "../../field-groups/services/teardown-entity-field-group-data";
import { teardownEntityI18n } from "../../i18n/migration/teardown-entity-i18n";
import {
  publishesPerLanguage,
  storesPerLanguage,
} from "../../i18n/per-language-storage";
import type { CompanionSchema } from "../../i18n/runtime/companion-io";
import type {
  PreparedCollectionSave,
  BuilderSaveSetup,
  CollectionSave,
  CollectionSaveDeps,
} from "../../schema/builder-save/collection-save";
import type { PendingCreateJournal } from "../../schema/builder-save/file-road-journal";
import { partWayPush } from "../../schema/builder-save/landing-push";
import { renamedFieldsOf } from "../../schema/builder-save/schema-change-save";
import {
  entityAfterUpdate,
  updateFills,
  type UpdateSettings,
} from "../../schema/builder-save/update-save";
import { getActiveExtensionSchema } from "../../schema/extension/active-schema";
import {
  sharedTablesOf,
  type SharedCompanionsAdapter,
} from "../../schema/ownership/shared-companions";
import type { SharedCompanions } from "../../schema/ownership/table-uses";
import type { BrowserRenameResolution } from "../../schema/pipeline/prompt-dispatcher/browser";
import { writeRegistryRows } from "../../schema/schema-version";
// Only the types: the schema pipeline that applies a change is loaded where a save applies one
// (`loadSchemaApply`).
import type {
  CollectionFileRoad,
  CollectionSchemaChange,
} from "../../schema/services/collection-schema-apply";
import { withSchemaChangeExcluded } from "../../schema/services/schema-change-exclusion";
import { calculateSchemaHash } from "../../schema/services/schema-hash";
import { fieldsDroppedFromRow } from "../../schema/services/translated-drops";
import { withSystemTextFields } from "../system-text-fields";

import type { ReadableOwnerSlugs } from "./collection-dependents";
import type { ConfirmedEntries } from "./collection-entry-counts";
import { collectionSaveIssuesDdl } from "./collection-save-issues-ddl";
import { collectionTableName } from "./collection-utils";
import type { ChosenCollection } from "./collections-that-can-go";
import { creationSecond } from "./creation-time";
import { slugLettersOf } from "./slug-as-stored";
import type { LeftByStop, StoppedDelete } from "./stopped-delete";
import type { TeardownAdapter } from "./teardown-adapter-in-transaction";

/** The parts of a collection's registry row its delete reads. */
interface DeletedCollectionRow {
  /** The registry row's id: a slug deleted and created again names a new one. */
  id?: unknown;
  createdAt?: unknown;
  tableName: string;
  labels?: { singular: string; plural: string };
  fields?: FieldDefinition[];
  /** Set on a code-first collection's row: its definition is the code's. */
  locked?: boolean | number | null;
}

/** A collection being removed, with those of its tables that stay since something else uses them. */
interface RemovedCollection {
  slug: string;
  collection: DeletedCollectionRow;
  keeps: ReadonlySet<string>;
  /** What became of every shared table of the delete, as it was decided before anything was written. */
  shared: SharedCompanions;
}

/**
 * The Builder save writer, loaded where a save runs: it brings the migration
 * generator and runner, which a service that saves nothing never needs.
 */
const loadCollectionSave = () =>
  import("../../schema/builder-save/collection-save");
const loadFileRoadJournal = () =>
  import("../../schema/builder-save/file-road-journal");

/**
 * The schema pipeline that applies a collection's change (the push, its
 * questions and the index-name checks), loaded where a create or an update
 * applies one: every boot registers this service and never saves a schema.
 */
const loadSchemaApply = () =>
  import("../../schema/services/collection-schema-apply");

/** Result shape returned by metadata service methods. */
export interface MetadataServiceResult {
  success: boolean;
  statusCode: number;
  message: string;
  data: Record<string, unknown> | Record<string, unknown>[] | null;
  meta?: Record<string, unknown>;
  /**
   * The failure's typed fields, so a boundary can rebuild the exact error
   * rather than guess it from the status. Absent on success and on an untyped
   * failure.
   */
  code?: string;
  messageKey?: string;
  publicData?: unknown;
}

/**
 * A NextlyError as a MetadataServiceResult failure: its public message, and the status its code
 * owns. NextlyError instances already carry public/log payloads in the right shape, so the
 * logContext is dropped here.
 */
function failureOf(error: NextlyError): MetadataServiceResult {
  return {
    success: false,
    statusCode: error.statusCode,
    message: error.publicMessage,
    data: null,
    // The code above all: a boundary rebuilding from status alone cannot tell
    // a DUPLICATE from a CONFLICT, and an occupied slug would be reported as
    // a stale-resource conflict.
    ...errorEnvelopeFields(error),
  };
}

/**
 * Convert any thrown error to a MetadataServiceResult failure shape.
 *
 * Maps DbErrors via NextlyError.fromDatabaseError; non-DbError throwables
 * route through the requested fallback path so caller-supplied status codes
 * (e.g. 400 for validation, 404 for not-found) still apply when the cause
 * is not a database failure. Identifying detail (slug, table name, etc.)
 * stays in logContext per §13.8 and never reaches the wire.
 */
function errorToMetadataResult(
  error: unknown,
  fallback: { statusCode: number; defaultMessage: string },
  dialect: SupportedDialect
): MetadataServiceResult {
  if (NextlyError.is(error)) return failureOf(error);
  // Best-effort DbError detection — fromDatabaseError handles both DbError
  // and arbitrary throwables and never leaks driver text. Free helper takes
  // dialect explicitly (no `this`); without normalising via toDbError(dialect)
  // first, real unique/fk violations would collapse to INTERNAL_ERROR and the
  // caller's fallback statusCode would always win.
  // A defect in our own code (a bad property access, a missing binding) is not
  // a caller mistake, so it must not inherit the caller's 4xx fallback. Left
  // unchecked, a TypeError reaches the wire as "Validation failed" and sends
  // the caller hunting through their payload for a bug that is ours.
  if (isProgrammerError(error)) {
    return {
      success: false,
      statusCode: 500,
      message: fallback.defaultMessage,
      data: null,
      // The thrown error itself, which is all this branch has to contribute:
      // a defect in our own code must not lend the result a typed code, but it
      // is the only thing that names where the defect was, and a boundary
      // rebuilding a bare 500 has nothing else to chain.
      ...errorEnvelopeFields(error),
    };
  }
  const mapped = NextlyError.fromDatabaseError(toDbError(dialect, error));
  // If the input was a true DbError, fromDatabaseError returns a non-internal
  // code. For anything else we honour the caller's fallback so e.g.
  // "Failed to create collection" stays a 400 not a 500.
  if (mapped.code === "INTERNAL_ERROR") {
    return {
      success: false,
      statusCode: fallback.statusCode,
      message: error instanceof Error ? error.message : fallback.defaultMessage,
      data: null,
      // The ORIGINAL throwable, not `mapped`. This branch exists to refuse
      // `mapped`'s typing so the caller's fallback status survives, and taking
      // its fields here would put back the code the branch just declined; the
      // thrown error is also the one that actually names the failure.
      ...errorEnvelopeFields(error),
    };
  }
  return {
    success: false,
    statusCode: mapped.statusCode,
    message: mapped.publicMessage,
    data: null,
    // The mapped error is typed too. Without its code a raw unique violation
    // becomes a code-less 409, which a boundary reads as staleness rather than
    // the duplicate it is, and a mapped timeout loses DATABASE_ERROR.
    ...errorEnvelopeFields(mapped),
  };
}

/**
 * Parse labels from a JSON string or return as-is if already an object.
 * SQLite stores JSON columns as strings, so we need to handle both cases.
 */
function parseLabels(
  labels: unknown
): { singular: string; plural: string } | undefined {
  if (!labels) return undefined;
  if (typeof labels === "string") {
    try {
      return JSON.parse(labels) as { singular: string; plural: string };
    } catch {
      return undefined;
    }
  }
  if (typeof labels === "object") {
    return labels as { singular: string; plural: string };
  }
  return undefined;
}

/**
 * CollectionMetadataService handles all collection-level CRUD operations.
 *
 * Responsibilities:
 * - Create new collections (schema generation, migration, registration)
 * - List collections with pagination and search
 * - Get single collection details
 * - Update collection metadata and schema
 * - Delete collections
 *
 * Uses the database adapter pattern for multi-database support (PostgreSQL, MySQL, SQLite).
 * Delegates actual database operations to DynamicCollectionService.
 *
 * @extends BaseService - Provides adapter access and transaction helpers
 *
 * @example
 * ```typescript
 * const metadataService = new CollectionMetadataService(
 *   adapter, logger, fileManager, collectionService
 * );
 * const result = await metadataService.createCollection({
 *   name: 'posts',
 *   label: 'Posts',
 *   fields: [...]
 * });
 * ```
 */
export class CollectionMetadataService extends BaseService {
  private permissionSeedService?: PermissionSeedService;
  /**
   * Where a Schema Builder save writes its definition and migration, and with
   * which config (`writeCollectionSave`). Set by the service registration;
   * absent, a create runs the collection's own DDL as it did before the
   * writer existed.
   */
  private builderSave?: BuilderSaveSetup;

  constructor(
    adapter: DrizzleAdapter,
    logger: Logger,
    private readonly fileManager: CollectionFileManager,
    private readonly collectionService: DynamicCollectionService
  ) {
    super(adapter, logger);
  }

  /**
   * The collection's translations table as the runtime reads it, or null for
   * one that keeps no values per language: for a reader outside this service
   * (the public-address phase) that must read every language on a write's
   * transaction, passed as `executor`.
   */
  companionSchemaOf(
    slug: string,
    executor?: unknown
  ): Promise<CompanionSchema | null> {
    return this.fileManager.loadCompanionSchema(slug, executor);
  }

  /**
   * Set where a Schema Builder save writes its definition and migration.
   * Called from the service registration, which knows the app's config.
   */
  setBuilderSave(setup: BuilderSaveSetup): void {
    this.builderSave = setup;
  }

  /**
   * Set the PermissionSeedService for auto-seeding permissions on collection changes.
   * Called from DI registration after both services are constructed.
   */
  setPermissionSeedService(service: PermissionSeedService): void {
    this.permissionSeedService = service;
  }

  /**
   * Seed CRUD permissions for a collection and assign to super_admin.
   * Non-blocking — errors are logged but do not fail the parent operation.
   */
  private async seedPermissionsForCollection(slug: string): Promise<void> {
    if (!this.permissionSeedService) return;

    try {
      const result =
        await this.permissionSeedService.seedCollectionPermissions(slug);

      if (result.newPermissionIds.length > 0) {
        await this.permissionSeedService.assignNewPermissionsToSuperAdmin(
          result.newPermissionIds
        );
      }

      if (result.created > 0) {
        this.logger.info(
          `Permissions seeded for collection "${slug}": ${result.created} created, ${result.skipped} already existed`
        );
      }
    } catch (error) {
      this.logger.warn(
        `Failed to seed permissions for collection "${slug}": ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  /**
   * Register a runtime-generated Drizzle schema in the adapter's table resolver
   * so the table is immediately usable without server restart.
   */
  private async registerRuntimeSchema(
    tableName: string,
    fields: FieldDefinition[],
    options?: {
      hasStatus?: boolean;
      localized?: boolean;
      // Whether the companion keeps a `_status` of its own: per-language publishing, which only
      // a translated Draft/Published collection has. The main table's flag when not given.
      companionStatus?: boolean;
    }
  ): Promise<void> {
    try {
      const { generateRuntimeSchema } = await import(
        "../../schema/services/runtime-schema-generator"
      );
      const dialect = this.adapter.getCapabilities().dialect;
      const localized = options?.localized === true;
      const { table } = generateRuntimeSchema(tableName, fields, dialect, {
        status: options?.hasStatus === true,
        // i18n: omit translatable columns from the main runtime table (they live in
        // the companion), so reads/writes in the current process are correct without
        // a restart — matching the just-created physical table.
        localized,
      });
      // The entry-list read resolves its SELECT columns from the file manager's own schema
      // cache, which is separate from the adapter resolver below. The schema-apply path
      // refreshes both (CollectionsHandler.refreshCollectionSchema); this metadata path must
      // too, or a localization toggle updates CRUD but leaves the read selecting the moved
      // column from a table that no longer has it. Same shared file manager instance, so this
      // reaches the exact cache the read consumes.
      this.fileManager.refreshSchema(tableName, table);
      const resolver = (
        this.adapter as unknown as {
          tableResolver?: {
            registerDynamicSchema?: (name: string, table: unknown) => void;
          };
        }
      ).tableResolver;
      if (resolver && typeof resolver.registerDynamicSchema === "function") {
        resolver.registerDynamicSchema(tableName, table);
      }
      // i18n: also push the companion `_locales` runtime table into BOTH consumers, so the
      // current process resolves it for localized reads/writes before any restart. The read
      // path caches the companion under `<table>_locales` in the same file-manager registry
      // (loadCompanionSchema), so a metadata change on an already-cached collection must
      // replace that entry too or entry reads keep the pre-change companion column set.
      if (localized) {
        const { buildCompanionRuntimeTable } = await import(
          "../../i18n/runtime/companion-registration"
        );
        const companion = buildCompanionRuntimeTable({
          slug: tableName,
          tableName,
          fields: fields,
          dialect,
          localized: true,
          status: options?.companionStatus ?? options?.hasStatus === true,
        });
        if (companion) {
          this.fileManager.refreshSchema(
            companion.companionTableName,
            companion.table
          );
          if (
            resolver &&
            typeof resolver.registerDynamicSchema === "function"
          ) {
            resolver.registerDynamicSchema(
              companion.companionTableName,
              companion.table
            );
          }
        }
      }
    } catch {
      // Non-fatal: schema will be registered on next server restart
    }
  }

  /**
   * Check if running in development mode.
   */
  private isDevelopment(): boolean {
    return process.env.NODE_ENV === "development";
  }

  /**
   * Register dynamic schemas with the file manager.
   *
   * @param schemas - Map of schema names to schema objects
   */
  registerDynamicSchemas(schemas: Record<string, unknown>): void {
    this.fileManager.registerSchemas(schemas);
  }

  /** Drop the cached Drizzle schema for one slug so the next load rebuilds it. */
  invalidateSchemaForSlug(collectionName: string): void {
    this.fileManager.invalidateSchemaForSlug(collectionName);
  }

  /**
   * Create a new collection.
   * Generates schema, migration files, and registers the collection.
   *
   * @param data - Collection creation data
   * @returns Service result with created collection or error
   */
  async createCollection(data: {
    name: string;
    label: string;
    description?: string;
    icon?: string;
    group?: string;
    useAsTitle?: string;
    hidden?: boolean;
    order?: number;
    sidebarGroup?: string;
    /** Whether the collection has the Draft/Published status feature enabled. */
    status?: boolean;
    /** i18n: whether the collection is localized (translatable fields + companion table). */
    localized?: boolean;
    /** Whether every save is recorded as a restorable version. */
    versions?: boolean;
    /** Whether writes bust cache tags. Default on; false opts out entirely. */
    revalidate?: boolean;
    /**
     * Whether writes are recorded to the webhook outbox. Default on; false
     * keeps this collection's content out of the outbox and every delivery.
     */
    webhooks?: boolean;
    fields: FieldDefinition[];
    /**
     * The canonical stored-hook shape, not a looser record: the registry row
     * these feed is typed with it, and the executor reads `config` and `order`
     * off every entry.
     */
    hooks?: StoredHookConfig[];
    createdBy?: string;
    /** The review workflow the collection names, by slug; absent means none. */
    workflow?: string;
  }): Promise<MetadataServiceResult> {
    // Every collection create reaches this point (the Builder, the root-exported
    // CollectionService and plugins' ctx.services), so the address is judged here, before any
    // migration is written or DDL runs, and outside the result mapping below so the refusal keeps
    // its address and reason. The rule as written reads the request alone, so it is asked before
    // the lock is taken: a malformed address is answered as one, not with a lock refusal.
    assertAddressAllowed("collection", data.name);
    // The whole create holds the schema lock: the slug check, the migration it runs in
    // development, its file and the registry row. A storage migration running beside it could
    // rename the tables this create is checked against and built beside. Refused at once, and
    // thrown rather than returned as a result, so every caller answers it as the same
    // SERVICE_UNAVAILABLE with the editor's message.
    const result = await withSchemaChangeExcluded(
      {
        adapter: this.adapter,
        logger: this.logger,
        label: `create collection "${data.name}"`,
        migrationsDir: this.builderSave?.migrationsDir,
        // The DDL runs here only in development; elsewhere this writes a migration file and a
        // registry row, and must not create the lock table on a role without DDL rights.
        issuesDdl: this.isDevelopment(),
      },
      // The create's journal row, once its file has run, is recorded on every way out of it.
      // The workflow it names takes effect in this process, for every caller of this service, in
      // the same critical section as the write: refreshes serialize with saves, so an older one
      // never publishes over a newer save's.
      async () => {
        const { withCreateJournal } = await loadFileRoadJournal();
        const created = await withCreateJournal(journal =>
          this.createCollectionExcluded(data, journal)
        );
        await workflowsFollowSave(created, data, data.name.toLowerCase());
        return created;
      }
    );
    return result;
  }

  /**
   * Write a create's definition and migration and, in development, run it,
   * through the Builder save writer; without one set up, run the create's own
   * DDL in development and keep its file, as before the writer. A refusal or
   * failure comes back as the result the caller returns.
   */
  private async writeCreate(
    artifacts: CollectionArtifacts,
    journal: PendingCreateJournal
  ): Promise<{
    refused?: MetadataServiceResult;
    /** Whether the migration that ran wrote the registry row already. */
    rowWritten: boolean;
  }> {
    const deps = this.saveDeps();
    if (deps !== undefined && artifacts.manifestEntity !== undefined) {
      try {
        // Keys and junctions to the tables their targets are stored in.
        const relations = await this.collectionService.writerRelations(
          artifacts.tableName,
          [],
          artifacts.metadata.fields
        );
        const { writeCollectionSave } = await loadCollectionSave();
        const save: CollectionSave = {
          slug: artifacts.metadata.slug,
          previous: null,
          entity: artifacts.manifestEntity,
          change: "create",
          junctions: relations.junctions,
          keys: relations.keys,
        };
        // The create's journal row is this service's to write, once its check of the table has
        // decided how the create went.
        const written = await writeCollectionSave(deps, save, {
          journal: "caller",
        });
        // Held from here: the file has run and committed, so every way out records the row.
        journal.hold(
          written.journalEvent === undefined
            ? undefined
            : { adapter: deps.adapter, save, event: written.journalEvent }
        );
        return { rowWritten: this.isDevelopment() };
      } catch (error: unknown) {
        const refused = errorToMetadataResult(
          error,
          {
            statusCode: 500,
            defaultMessage: "The collection's migration could not be written",
          },
          this.dialect
        );
        return { refused, rowWritten: false };
      }
    }
    if (this.isDevelopment()) {
      try {
        // The artefact carries the registry-row upsert so the committed file
        // recreates it where the Builder has never run. This database gets
        // that row from `registerCollection` below, and it refuses a slug
        // that already exists -- so what runs HERE is the DDL alone.
        await this.fileManager.runMigration(
          artifacts.localMigrationSQL ?? artifacts.migrationSQL
        );
      } catch (migrationError: unknown) {
        const refused = errorToMetadataResult(
          migrationError,
          {
            statusCode: 500,
            defaultMessage: "The collection's table could not be created",
          },
          this.dialect
        );
        return { refused, rowWritten: false };
      }
    }
    // The Drizzle `.ts` schema is no longer written — the runtime builds it
    // from dynamic_collections metadata (see CollectionFileManager.saveMigration).
    await this.fileManager.saveMigration(
      artifacts.migrationSQL,
      artifacts.migrationFileName
    );
    return { rowWritten: false };
  }

  /**
   * Write an update's definition and migration through the Builder save
   * writer. In development, an untranslated collection's change that keeps
   * every field's Unique and carries no values across it runs its own
   * migration file, as the schema dialog's save does, with what the road does
   * around the file (`updateRunsFile`), so a deploy replays exactly what ran
   * here; any other is recorded applied once the update's own push has run. A
   * settings-only update writes the settings-only migration, recorded the
   * same way. A refusal or failure comes back as the result the caller
   * returns. `writeRow`, the update's registry write, runs in the transaction
   * that records the files (on the file road, the file's own), so a failed
   * write takes their record back with it. A change that stopped
   * part way is settled to what of it applied (`onSettled`): the same write
   * records the fields that landed, and `settled` is told them, so the caller
   * can bring the running shape to them.
   */
  private async writeUpdate(
    deps: CollectionSaveDeps,
    slug: string,
    before: DeletedCollectionRow,
    artifacts: {
      metadataUpdates: { fields?: FieldDefinition[] };
      /** What the update's push is answered with: its renames and fills go into the file too. */
      pushAnswers: {
        renameResolutions: readonly BrowserRenameResolution[];
        fills: ReadonlyArray<{
          field: string;
          value: unknown;
          required: boolean;
        }>;
      };
    },
    update: UpdateSettings,
    /**
     * Where the update changes its table: its push, the road its file would take instead
     * (`collectionFileRoad`), and the archive brought up to date before either archives anything.
     * Undefined for a settings-only update.
     */
    reshape:
      | {
          push: (onLanded: () => void) => Promise<void>;
          road: CollectionFileRoad;
          ensureArchive: () => Promise<void>;
        }
      | undefined,
    writeRow: (applied?: FieldDefinition[]) => Promise<void>,
    settled: (applied: FieldDefinition[]) => void
  ): Promise<MetadataServiceResult | undefined> {
    // A push that fails after changing the database keeps the update's files, recorded applied
    // nowhere, and its failure tells the admin so; one that fails before withdraws them.
    // An update with no push (settings only) changes no table, so a failure recording it leaves
    // nothing applied: the writer withdraws its files as before any change (`"unchanged"`).
    const pushed = partWayPush(reshape?.push ?? (() => Promise.resolve()));
    const appliedBy =
      reshape === undefined
        ? async () => {
            await pushed.appliedBy();
            return "unchanged" as const;
          }
        : pushed.appliedBy;
    try {
      const { definitionBeforeSave } = await import(
        "../../schema/builder-save/definition-before"
      );
      const definition = await definitionBeforeSave(deps);
      const previous =
        definition.collections.find(c => c.slug === slug) ??
        definitionOfRow(slug, before);
      const beforeFields = before.fields ?? [];
      const fields = artifacts.metadataUpdates.fields ?? beforeFields;
      // Keys and junctions to the tables their targets are stored in.
      const relations = await this.collectionService.writerRelations(
        before.tableName,
        beforeFields,
        fields
      );
      const { writeCollectionSave } = await loadCollectionSave();
      const entity = entityAfterUpdate(previous, update, fields);
      const save = {
        slug,
        previous,
        entity,
        change: "update" as const,
        // What the update's push does, written as the schema dialog's save
        // writes it, so a deploy replaying the file ends as this database.
        renamedFields: renamedFieldsOf(artifacts.pushAnswers.renameResolutions),
        resolutions: updateFills(artifacts.pushAnswers.fills, fields),
        junctions: relations.junctions,
        keys: relations.keys,
      };
      // A change stopped part way, settled: the row records the fields that landed
      // (`appliedFieldsOf`), in the settle's own transaction. Laid over the writer's own
      // baseline (`previous`, the definition), as its settled definition is, so the row and the
      // definition agree even where an earlier stop left the registry row behind it. The
      // definition holds each field as the registry stores it.
      const onSettled: NonNullable<
        NonNullable<Parameters<typeof writeCollectionSave>[2]>["onSettled"]
      > = async report => {
        const { appliedFieldsOf } = await import(
          "../../schema/builder-save/stopped-save"
        );
        const applied = appliedFieldsOf(
          previous.fields,
          entity.fields,
          report
        ) as unknown as FieldDefinition[];
        await writeRow(applied);
        // Told once the settle commits: one rolled back leaves the running shape as it was.
        await this.adapter.afterCommit(() => settled(applied));
      };
      // Asked only where development runs the save, as the dialog asks it: elsewhere the writer
      // writes the file for the deploy and runs nothing.
      const runsFile =
        reshape !== undefined &&
        deps.applies &&
        (await reshape.road.updateRunsFile());
      if (reshape !== undefined && runsFile) {
        const { road, ensureArchive } = reshape;
        // In the push's order: its preconditions before anything is written, then the writer's
        // own checks, and only once those have passed the archive written ahead of the file.
        await road.judge();
        await writeCollectionSave(deps, save, {
          beforeWrite: async () => {
            await ensureArchive();
            await road.before();
          },
          // The row in the file's own transaction, and a file stopped part way settled to what of
          // it applied, as the dialog's file road does. An update runs its file only where nothing
          // is stored per language (`updateRunsFile`), so no translations table is brought in step
          // after the file and the row joins its transaction.
          inLastTransaction: () => writeRow(),
          onSettled,
        });
        await road.after();
        return undefined;
      }
      const written = await writeCollectionSave(deps, save, {
        appliedBy,
        inLastTransaction: () => writeRow(),
        onSettled,
      });
      // A settle that failed is told after the push's own failure, never in its place.
      pushed.throwIfFailed(
        written.files,
        written.checked,
        written.settleFailure
      );
      return undefined;
    } catch (error: unknown) {
      return errorToMetadataResult(
        error,
        {
          statusCode: 500,
          defaultMessage: "The schema change could not be applied",
        },
        this.dialect
      );
    }
  }

  /**
   * The one rule every kind's create follows (`clearLeftoverStorage`): every table of the family
   * probed first, a family holding rows refused naming each table and its row count, an empty one
   * dropped. A collection's family is its main table, its translations table and the junction
   * tables its many-to-many fields make; field-group rows naming its table as their parent count as
   * its content, so a leftover whose content lives there is refused rather than cleared. Dropped
   * without CASCADE: anything else depending on these tables has already refused the create.
   *
   * A table a registered entity stores in is never a leftover, however empty: the create is
   * refused first if its tables overlap one's (`assertTablesUnclaimed`).
   *
   * Anything this step throws that is not already a `NextlyError` (a refusal of the rule's own) is
   * a server-side failure, reported as one (`NextlyError.internal`), never as the caller's mistake.
   */
  private async clearLeftoverCollection(
    slug: string,
    tableName: string,
    fields: FieldDefinition[]
  ): Promise<void> {
    try {
      await this.assertTablesUnclaimed(slug, tableName, fields);
      await this.clearLeftoverTables(slug, tableName, fields);
    } catch (error: unknown) {
      if (NextlyError.is(error)) throw error;
      throw NextlyError.internal({
        cause: error instanceof Error ? error : undefined,
        logContext: { step: "clear leftover storage", slug, tableName },
      });
    }
  }

  /** The clearing itself (`clearLeftoverStorage`), once no registered entity claims a table. */
  private async clearLeftoverTables(
    slug: string,
    tableName: string,
    fields: FieldDefinition[]
  ): Promise<void> {
    const adapter = this.adapter;
    const [
      { clearLeftoverStorage },
      { junctionTablesOf },
      { countEntityComponentRows },
    ] = await Promise.all([
      import("../../schema/services/leftover-storage"),
      import("../../schema/services/field-column-descriptor"),
      import("../../field-groups/services/teardown-entity-field-group-data"),
    ]);
    await clearLeftoverStorage({
      adapter,
      kind: "collection",
      slug,
      tableName,
      makesJunctionTables: true,
      plannedJunctions: junctionTablesOf(tableName, fields),
      ownedElsewhere: () =>
        countEntityComponentRows({ adapter, parentTable: tableName }),
      logger: this.logger,
      // The translations table references the main one, so it goes first.
      dropFamily: async () => {
        await adapter.dropTable(`${tableName}_locales`, { ifExists: true });
        await adapter.dropTable(tableName, { ifExists: true });
      },
    });
  }

  /**
   * Refuses the create when a table it would build or clear (`collectionOwnTables`: its main table,
   * its `_locales` translations table and its fields' junction tables) is one a registered
   * collection, Single or field group stores in: its main table, its translations table, or, for a
   * collection or Single, a junction of its own fields, a name `options.junctionTable` gives
   * included. A collection registered before the `-locales` address was reserved, or whose row
   * keeps a table name of its own, can store in `dc_<slug>_locales`; a junction can be named
   * `dc_<slug>`. Either would otherwise be taken for this create's leftover and dropped.
   */
  private async assertTablesUnclaimed(
    slug: string,
    tableName: string,
    fields: FieldDefinition[]
  ): Promise<void> {
    const [
      { collectionOwnTables },
      { CollectionRegistryService },
      { SingleRegistryService },
      { FieldGroupRegistryService },
    ] = await Promise.all([
      import("../../schema/services/field-column-descriptor"),
      import("./collection-registry-service"),
      import("../../singles/services/single-registry-service"),
      import("../../field-groups/services/field-group-registry-service"),
    ]);
    const [collections, singles, fieldGroups] = await Promise.all([
      new CollectionRegistryService(
        this.adapter,
        this.logger
      ).getAllCollections(),
      new SingleRegistryService(this.adapter, this.logger).getAllSingles(),
      new FieldGroupRegistryService(
        this.adapter,
        this.logger
      ).getAllComponents(),
    ]);
    const wanted = new Set(collectionOwnTables(tableName, fields));
    // A field group's fields make no junction table: a component row keeps a many-to-many itself.
    const tablesOf = (entity: {
      tableName: string;
      fields?: unknown;
    }): string[] =>
      Array.isArray(entity.fields)
        ? collectionOwnTables(
            entity.tableName,
            entity.fields as Parameters<typeof collectionOwnTables>[1]
          )
        : [entity.tableName, `${entity.tableName}_locales`];
    // Every registered entity, none left out by its slug: the slug guard has already ruled out a
    // collection or Single of this one, and a field group may share it while storing anywhere.
    const owners = [
      ...collections,
      ...singles,
      ...fieldGroups.map(group => ({ ...group, fields: undefined })),
    ];
    for (const owner of owners) {
      const claimed = tablesOf(owner).find(table => wanted.has(table));
      if (claimed === undefined) continue;
      throw NextlyError.duplicate({
        logContext: {
          reason: "a registered entity stores in a table this create builds",
          slug,
          tableName,
          ownedBy: owner.slug,
          claimed,
        },
      });
    }
  }

  /**
   * What the create left out of its table, as one line, or null when the table holds every
   * requested column as the type asked for (`columnsTheCreateLeftOut`). The request is the desired
   * table a push compares the live one with, built as the creating SQL renders a collection's
   * columns: its translatable fields kept on the translations table, not this one.
   */
  private async columnsLeftOut(
    tableName: string,
    fields: FieldDefinition[],
    data: { status?: boolean; localized?: boolean }
  ): Promise<string | null> {
    const [
      { buildDesiredTableFromFields },
      { columnsTheCreateLeftOut, describeColumnsLeftOut },
    ] = await Promise.all([
      import("../../schema/pipeline/diff/build-from-fields"),
      import("../../schema/services/created-table-shape"),
    ]);
    const dialect = this.adapter.getCapabilities().dialect;
    const leftOut = await columnsTheCreateLeftOut(
      this.adapter.getDrizzle(),
      dialect,
      buildDesiredTableFromFields(tableName, fields, dialect, {
        builtBy: "collection",
        hasStatus: data.status === true,
        localized: storesPerLanguage(data),
      })
    );
    return leftOut.length === 0 ? null : describeColumnsLeftOut(leftOut);
  }

  private async createCollectionExcluded(
    data: Parameters<CollectionMetadataService["createCollection"]>[0],
    journal: PendingCreateJournal
  ): Promise<MetadataServiceResult> {
    // Against the addresses as they stand now that the lock is held, so a collection or Single
    // registered while this request waited is not built over.
    await assertGlobalResourceSlugAvailable(this.adapter, data.name, {
      addressKind: "collection",
    });
    // A field group's fields are changed only in its own editor, for a request's save: asked
    // outside the result mapping below, so its code and field reach the answer.
    await judgeFieldGroupCopies(data.fields);
    try {
      const artifacts = await this.collectionService.generateCollection(data);

      // A save applies whole or fails whole: in development the migration runs before anything is
      // recorded, so a change the database refuses leaves no file, no registry row and nothing
      // reported as applied.
      if (this.isDevelopment()) {
        // An index name the new table takes may already be held elsewhere, where the create's
        // IF NOT EXISTS would skip it: refused before the table is created, naming the holder.
        // A precondition, so it runs before the leftover below is cleared: a create it refuses
        // has changed nothing.
        const { refuseNewCollectionIndexNamesTaken } = await loadSchemaApply();
        try {
          await refuseNewCollectionIndexNamesTaken(this.adapter, {
            slug: data.name,
            tableName: artifacts.tableName,
            fields: artifacts.metadata.fields,
            localized: data.localized === true,
          });
        } catch (refusal: unknown) {
          return errorToMetadataResult(
            refusal,
            {
              statusCode: 400,
              defaultMessage: "The collection's indexes could not be created",
            },
            this.dialect
          );
        }
        // Nor is a table made that a migration still waiting to run would drop again.
        const deps = this.saveDeps();
        if (deps !== undefined) {
          const [{ refuseOverWaitingDrop }, { collectionOwnTables }] =
            await Promise.all([
              loadCollectionSave(),
              import("../../schema/services/field-column-descriptor"),
            ]);
          await refuseOverWaitingDrop(
            deps,
            artifacts.metadata.slug,
            collectionOwnTables(artifacts.tableName, artifacts.metadata.fields)
          );
        }
        // A table already standing where this create builds is never adopted: empty, it is
        // dropped so the create renders every column from this request; holding rows, the create
        // is refused before any statement runs (`clearLeftoverStorage`). What it throws is always
        // a `NextlyError`, which the create's own handler below reports by its code.
        await this.clearLeftoverCollection(
          artifacts.metadata.slug,
          artifacts.tableName,
          artifacts.metadata.fields
        );
      }

      // The definition, then the migration `migrate:create` would write for
      // this collection and, in development, that file run as `nextly migrate`
      // runs it (`writeCollectionSave`).
      const write = await this.writeCreate(artifacts, journal);
      if (write.refused !== undefined) return write.refused;

      // Why the create failed after its file ran, where it did: its journal row's reason.
      let problem: string | undefined;
      if (this.isDevelopment()) {
        try {
          // Applied only when the table holds every requested column as the type asked for: a
          // table standing under the name says nothing about its columns.
          const leftOut = await this.columnsLeftOut(
            artifacts.tableName,
            artifacts.metadata.fields,
            data
          );
          if (leftOut === null) {
            artifacts.metadata.migrationStatus = "applied";
            // The fields as the registry stores them, not as the request spelled them: the
            // table's columns were named from the stored names, and a restart rebuilds these
            // tables from them.
            await this.registerRuntimeSchema(
              artifacts.tableName,
              artifacts.metadata.fields,
              {
                hasStatus: data.status === true,
                // i18n: register the main table without translatable columns and register
                // the companion, so reads/writes route localized fields correctly.
                localized: storesPerLanguage(data),
                // As the migration laid it out: a collection that is not translated publishes
                // as a document, so its companion has no `_status` even when it is Draft/Published.
                companionStatus: publishesPerLanguage(data),
              }
            );
          } else {
            artifacts.metadata.migrationStatus = "failed";
            problem = `Table "${artifacts.tableName}" was not created as requested: ${leftOut}`;
            this.logger.error(problem);
          }
        } catch (migrationError: unknown) {
          artifacts.metadata.migrationStatus = "failed";
          problem = `Migration execution failed: ${migrationError instanceof Error ? migrationError.message : String(migrationError)}`;
          this.logger.error(problem);
        }
      }

      // Database operation — convert DB errors via NextlyError.fromDatabaseError.
      // The factory's generic "Resource already exists." replaces the legacy
      // override "Collection with this name already exists" because §13.8
      // forbids identifier echoing on the wire; the slug remains in logContext
      // through fromDatabaseError's `cause` chain.
      let collection;
      try {
        // A migration the writer ran carries the registry row's upsert, as
        // every deploy needs it, so the row stands already: it takes the rest
        // of the metadata. Otherwise the row is written here.
        // The row and the stored schema version in one transaction, so the
        // version's count moves with the save it records (`writeRegistryRows`).
        collection = await writeRegistryRows(this.adapter, () =>
          write.rowWritten
            ? this.collectionService.updateCollectionMetadata(
                artifacts.metadata.slug,
                artifacts.metadata
              )
            : this.collectionService.registerCollection(artifacts.metadata)
        );
      } catch (dbError: unknown) {
        // Answered as a result, not thrown: the row is recorded failed here.
        await journal.recordThrown(dbError);
        return errorToMetadataResult(
          dbError,
          {
            statusCode: 500,
            defaultMessage: "Failed to save collection to database",
          },
          this.dialect
        );
      }

      // The journal's row of a create whose file ran here, now that its status is recorded: one
      // row, done or failed with the reason, never "done" for a create recorded as failed.
      await journal.record(artifacts.metadata.migrationStatus, problem);

      // Auto-seed CRUD permissions for the new collection
      await this.seedPermissionsForCollection(artifacts.metadata.slug);

      return {
        success: true,
        statusCode: 201,
        message: this.isDevelopment()
          ? "Collection created! Restart the app to use it in production."
          : "Collection created! Deploy and restart to apply changes.",
        data: collection,
      };
    } catch (error: unknown) {
      // A failure after the create's file ran, answered as a result: its row is recorded failed.
      await journal.recordThrown(error);
      // Validation or file-system errors keep the legacy 400 status. DB errors
      // bubbling up here (rare — most are caught at the inner try/catch) are
      // routed through fromDatabaseError so we never echo driver text.
      return errorToMetadataResult(
        error,
        {
          statusCode: 400,
          defaultMessage: "Failed to create collection",
        },
        this.dialect
      );
    }
  }

  /**
   * List collections with pagination, search, and sorting.
   *
   * Includes schema by default since the UI needs field counts for display.
   * Consumers can set includeSchema: false for API-only use cases where
   * field details are not needed.
   *
   * @param options - Pagination, search, and sort options
   * @returns Paginated list of collections
   */
  async listCollections(options?: {
    page?: number;
    limit?: number;
    search?: string;
    // "name" is the admin/API alias for "slug" — both sort on the slug column.
    sortBy?: "name" | "slug" | "createdAt" | "updatedAt";
    sortOrder?: "asc" | "desc";
    includeSchema?: boolean;
    /**
     * Restrict results to these slugs, applied as a query condition so the
     * `total` this returns counts only rows the caller may see.
     */
    slugAllowlist?: string[];
    /**
     * Leave out these slugs, as a query condition the same way: the plugins'
     * collections, on the list of the site's own.
     */
    slugDenylist?: string[];
  }): Promise<MetadataServiceResult> {
    try {
      // Include schema by default since the UI needs field counts
      // Consumers can override with includeSchema: false for API-only use cases
      const result = await this.collectionService.listCollections({
        ...options,
        includeSchema: options?.includeSchema ?? true,
      });

      // Transform database format to API format expected by the UI
      // Database: { slug, labels: { singular, plural }, fields }
      // API: { name, label, labels (parsed), schemaDefinition: { fields } }
      const transformedCollections = (
        result.collections as unknown as Record<string, unknown>[]
      ).map(collection => {
        // Inject synthetic title/slug field definitions for entry forms.
        // These columns ALWAYS exist in the physical table (enforced by
        // runtime-schema-generator.ts) so the admin UI needs field configs
        // for them to render inputs. Skip if the user already defined them
        // in their code-first config (mirrors the dedup in
        // runtime-schema-generator.ts lines 97-107).
        const baseFields = (collection.fields || []) as Record<
          string,
          unknown
        >[];
        const fields = withSystemTextFields(baseFields);

        // Parse labels from JSON string if needed (SQLite stores JSON as strings)
        const parsedLabels = parseLabels(collection.labels);

        return {
          ...collection,
          // Map slug to name for UI compatibility
          name: collection.slug,
          // Map labels.singular to label for UI compatibility
          label: parsedLabels?.singular || collection.slug,
          // Always provide labels as a parsed object so plural form is accessible
          labels: parsedLabels,
          // Set fields at root level (admin checks this first)
          fields,
          // Also wrap in schemaDefinition for backwards compatibility
          schemaDefinition: {
            fields,
          },
        };
      });

      // Debug: log admin fields to verify sidebarGroup in API response.
      // `c.slug` and `c.admin.sidebarGroup` are typed `unknown`; narrow each to a
      // string before interpolation to satisfy restrict-template-expressions and
      // no-base-to-string (which forbid stringifying objects via template literals).
      this.logger.info("[listCollections] Collections admin summary", {
        detail: transformedCollections
          .map((c: Record<string, unknown>) => {
            const slug = typeof c.slug === "string" ? c.slug : String(c.slug);
            const sidebarGroupRaw = (
              c.admin as Record<string, unknown> | undefined
            )?.sidebarGroup;
            const sidebarGroup =
              typeof sidebarGroupRaw === "string" && sidebarGroupRaw.length > 0
                ? sidebarGroupRaw
                : "none";
            return `${slug}: sidebarGroup=${sidebarGroup}`;
          })
          .join(", "),
      });

      return {
        success: true,
        statusCode: 200,
        message: "Collections fetched successfully",
        data: transformedCollections,
        meta: {
          total: result.total,
          page: result.page,
          limit: result.limit,
          totalPages: result.totalPages,
        },
      };
    } catch (error: unknown) {
      // List failures default to 500. fromDatabaseError handles real DB
      // errors with the §13.8-compliant generic public message.
      return errorToMetadataResult(
        error,
        {
          statusCode: 500,
          defaultMessage: "Failed to fetch collections",
        },
        this.dialect
      );
    }
  }

  /**
   * Get a single collection by name.
   *
   * @param params - Parameters containing collection name
   * @returns Collection details or error
   */
  async getCollection(params: {
    collectionName: string;
  }): Promise<MetadataServiceResult> {
    try {
      const collection = await this.collectionService.getCollection(
        params.collectionName
      );

      // Transform database format to API format expected by the UI
      // Database: { slug, labels: { singular, plural }, fields }
      // API: { name, label, labels (parsed), schemaDefinition: { fields } }
      // For dynamic collections (not code-first or built-in), inject the slug field
      // at the beginning of the fields array so it appears in the entry form.
      // Dynamic collections: source is "ui", undefined, or null
      // Code-first collections: source is "code" or "built-in"

      // At the debug level, as are the two lines below: a command or a build
      // reads every collection, often many times, so these are written only
      // when asked for (`--verbose` on the command line, `DEBUG=1` for the
      // fallback console logger).
      this.logger.debug(
        `getCollection - raw DB record for "${params.collectionName}"`,
        {
          id: collection.id,
          slug: collection.slug,
          name: collection.name,
          label: collection.label,
          labelsRaw: collection.labels,
          labelsType: typeof collection.labels,
          source: collection.source,
        }
      );

      // Inject synthetic title/slug field definitions for the entry form
      // unless the user already defined them in their code-first config.
      // See note above in the list handler for why this applies to both
      // code-first and UI-first collections.
      const baseFields = (collection.fields || []) as Array<{
        name?: string;
        [k: string]: unknown;
      }>;
      const fields = withSystemTextFields(baseFields);

      // Parse labels from JSON string if needed (SQLite stores JSON as strings)
      const parsedLabels = parseLabels(collection.labels);

      this.logger.debug(
        `getCollection - parsed labels for "${params.collectionName}"`,
        {
          parsedLabels,
          finalName: collection.slug,
          finalLabel: parsedLabels?.singular || collection.slug,
        }
      );

      const transformedCollection = {
        ...collection,
        // Map slug to name for UI compatibility
        name: collection.slug,
        // Map labels.singular to label for UI compatibility
        label: parsedLabels?.singular || collection.slug,
        // Always provide labels as a parsed object so plural form is accessible
        labels: parsedLabels,
        // Set fields at root level (admin checks this first)
        fields,
        // Also wrap in schemaDefinition for backwards compatibility
        schemaDefinition: {
          fields,
        },
        // Which letters the collection's new addresses keep, so the entry
        // form makes an address as the server would.
        slugLetters:
          typeof collection.slug === "string"
            ? slugLettersOf(collection.slug)
            : "any",
      };

      this.logger.debug(
        `getCollection - final transformed for "${params.collectionName}"`,
        {
          name: transformedCollection.name,
          label: transformedCollection.label,
          labels: transformedCollection.labels,
        }
      );

      return {
        success: true,
        statusCode: 200,
        message: "Collection fetched successfully",
        data: transformedCollection,
      };
    } catch (error: unknown) {
      // The underlying registry now throws NextlyError.notFound which carries
      // its own publicMessage and 404 status — pass it through. Anything else
      // falls back to the legacy 404 default the original code used.
      return errorToMetadataResult(
        error,
        {
          statusCode: 404,
          defaultMessage: "Collection not found",
        },
        this.dialect
      );
    }
  }

  /**
   * Update a collection's metadata and/or schema.
   *
   * @param params - Parameters containing collection name
   * @param body - Update data (label, description, icon, fields)
   * @returns Updated collection or error
   */
  async updateCollection(
    params: { collectionName: string },
    body: {
      label?: string;
      description?: string;
      icon?: string;
      group?: string;
      useAsTitle?: string;
      hidden?: boolean;
      order?: number;
      sidebarGroup?: string;
      /** Toggle Draft/Published. Honoured when defined; undefined leaves it unchanged. */
      status?: boolean;
      /** i18n: toggle Internationalization. Honoured when defined; undefined leaves it unchanged. */
      localized?: boolean;
      /** Toggle version history. Honoured when defined; undefined leaves it unchanged. */
      versions?: boolean;
      /** Toggle cache revalidation. Honoured when defined; undefined leaves it unchanged. */
      revalidate?: boolean;
      /** Toggle webhook recording. Honoured when defined; undefined leaves it unchanged. */
      webhooks?: boolean;
      fields?: FieldDefinition[];
      /**
       * The canonical stored-hook shape, not a looser record: the registry row
       * these feed is typed with it, and the executor reads `config` and `order`
       * off every entry.
       */
      hooks?: StoredHookConfig[];
      /** The review workflow it names, by slug; null removes it, undefined leaves it. */
      workflow?: string | null;
    }
  ): Promise<MetadataServiceResult> {
    // The whole update holds the schema lock, from the registry read the update is generated from
    // to the registry write, so a storage migration cannot move the table between them.
    const result = await withSchemaChangeExcluded(
      {
        adapter: this.adapter,
        logger: this.logger,
        label: `update collection "${params.collectionName}"`,
        migrationsDir: this.builderSave?.migrationsDir,
        // Only a save that reshapes the table, in development, issues DDL here; a label or admin
        // option change writes the registry row alone.
        issuesDdl: collectionSaveIssuesDdl(body, this.isDevelopment()),
      },
      // A change to its workflow, or to what the workflow needs, takes effect in this process, for
      // every caller of this service, in the same critical section as the write: refreshes
      // serialize with saves, so an older one never publishes over a newer save's.
      async () => {
        const updated = await this.updateCollectionExcluded(params, body);
        await workflowsFollowSave(updated, body, params.collectionName);
        return updated;
      }
    );
    return result;
  }

  /** The save, once the schema lock is held. */
  private async updateCollectionExcluded(
    params: { collectionName: string },
    body: Parameters<CollectionMetadataService["updateCollection"]>[1]
  ): Promise<MetadataServiceResult> {
    // A field group's fields are changed only in its own editor, for a request's save: asked
    // outside the result mapping below, so its code and field reach the answer.
    await judgeFieldGroupCopies(
      body.fields,
      async () =>
        (await this.collectionService.getCollection(params.collectionName))
          .fields
    );
    try {
      // The collection as it stands before the save, read inside the lock: what the apply changes
      // it from.
      const before = await this.collectionService.getCollection(
        params.collectionName
      );
      const updateArtifacts =
        await this.collectionService.generateCollectionUpdate(
          params.collectionName,
          body
        );

      // In development the update takes its change through one push of the
      // schema pipeline, with the archive it needs and what the push leaves
      // out of its diff (a renamed field group's association, the junction
      // tables), as it always has.
      //
      // `onLanded` is told once the push may have changed the database, so a failure after it,
      // of the push or of what follows it, keeps the update's files (`partWayPush`).
      const wasLocalized =
        (before as { localized?: boolean }).localized === true;
      const wasStatus = (before as { status?: boolean }).status === true;
      const beforeFields = (before.fields ?? []) as FieldDefinition[];
      // The update's change as either road takes it: the push applies it, or the update's own
      // migration file carries it with what the road does around the file (`collectionFileRoad`).
      const change: CollectionSchemaChange = {
        slug: params.collectionName,
        collection: { tableName: before.tableName, fields: beforeFields },
        fields: updateArtifacts.metadataUpdates.fields ?? beforeFields,
        wasLocalized,
        isLocalized:
          body.localized !== undefined ? body.localized === true : wasLocalized,
        status: body.status !== undefined ? body.status === true : wasStatus,
        wasStatus,
        renameResolutions: updateArtifacts.pushAnswers.renameResolutions,
        eventResolutions: [],
        legacyResolutions: updateArtifacts.pushAnswers.legacyResolutions,
        // An update's request is its own consent to every field it drops, as its own drops are
        // answered: a translated field's values in the translations table included, which the
        // push asks by name before the companion's step drops them (`unconfirmedTranslatedDrops`).
        confirmedBeside: {
          tableName: before.tableName,
          byFieldName: Object.fromEntries(
            fieldsDroppedFromRow({
              tableName: before.tableName,
              builtBy: "collection",
              dialect: this.dialect,
              oldFields: beforeFields,
              newFields: updateArtifacts.metadataUpdates.fields ?? beforeFields,
              wasLocalized,
              isLocalized:
                body.localized !== undefined
                  ? body.localized === true
                  : wasLocalized,
            }).map(field => [field.name, { action: "confirm_drop" as const }])
          ),
        },
        fills: updateArtifacts.pushAnswers.fills,
        // The save detects its own renames; every other pair is a drop and an add.
        dropAndAddUnansweredRenames: true,
      };
      const { applyCollectionSchemaChange, collectionFileRoad } =
        await loadSchemaApply();
      // The file creates the archive when it is missing but cannot add the kind column to an
      // archive from before rows recorded it, which the archive's writes name: brought up to date
      // before either road archives anything.
      const ensureArchive = async (): Promise<void> => {
        if (!updateArtifacts.needsArchive) return;
        const { ensureI18nArchive } = await import(
          "../../i18n/migration/ensure-archive"
        );
        await ensureI18nArchive(
          this.adapter,
          this.adapter.getCapabilities().dialect
        );
      };
      const pushUpdate = async (onLanded?: () => void): Promise<void> => {
        // The file is what a database built from migrations replays; this database takes the
        // change through one apply of the schema pipeline, as the schema dialog's does, which
        // diffs the table as it is, so a save the database refused part-way is finished by the
        // next.
        await ensureArchive();
        await applyCollectionSchemaChange({
          ...change,
          ...(onLanded === undefined ? {} : { onLanded }),
        });
        // What the push leaves out of its diff, once it has run: a renamed field group's
        // association and the junction tables, as the file carries them.
        if (updateArtifacts.besideStatements) {
          await this.fileManager.runMigration(updateArtifacts.besideStatements);
        }
      };
      // With the Builder save writer set up, the update's migration is
      // `migrate:create`'s, recorded applied once the push has run, and a
      // settings-only update writes the settings-only migration.
      const writerDeps = this.saveDeps();
      // The registry row as the save writer wrote it, in the transaction that records the update's
      // files applied (development only); left unset, it is written below.
      let updatedInSave: Awaited<
        ReturnType<DynamicCollectionService["updateCollectionMetadata"]>
      >;
      let writtenInSave = false;
      // A failure after the change and its migration were saved without the save writer: the row
      // still records them, and this is the answer once it has.
      let loadFailure: NextlyError | undefined;
      // Where the save writer settled a push that stopped part way: the fields that landed.
      let settledFields: FieldDefinition[] | undefined;
      if (writerDeps !== undefined) {
        const refused = await this.writeUpdate(
          writerDeps,
          params.collectionName,
          before,
          updateArtifacts,
          body,
          updateArtifacts.migrationSQL
            ? {
                push: pushUpdate,
                road: collectionFileRoad(change),
                ensureArchive,
              }
            : undefined,
          async (applied?: FieldDefinition[]) => {
            // The row and the stored schema version in one transaction, joined to the record of
            // the files (`writeRegistryRows`): recorded applied, as the files are. A settled stop
            // records the fields that landed rather than those asked for.
            updatedInSave = await writeRegistryRows(this.adapter, () =>
              this.collectionService.updateCollectionMetadata(
                params.collectionName,
                {
                  ...updateArtifacts.metadataUpdates,
                  // With the hash of those fields, as the update's own is of the fields it
                  // asked for (`calculateSchemaHash`, as `generateCollectionUpdate` computes it).
                  ...(applied === undefined
                    ? {}
                    : {
                        fields: applied,
                        schemaHash: calculateSchemaHash(
                          applied as unknown as Parameters<
                            typeof calculateSchemaHash
                          >[0]
                        ),
                      }),
                  ...(updateArtifacts.migrationSQL || applied !== undefined
                    ? { migrationStatus: "applied" as const }
                    : {}),
                }
              )
            );
            writtenInSave = true;
          },
          applied => {
            settledFields = applied;
          }
        );
        if (refused !== undefined) {
          // A settled stop is answered as the failure it is, with this process's running shape
          // brought to what landed first, so a write or read through the API reaches it.
          if (settledFields !== undefined) {
            const wasLocalized =
              (before as { localized?: boolean }).localized === true;
            const isLocalized =
              body.localized !== undefined
                ? body.localized === true
                : wasLocalized;
            const wasStatus = (before as { status?: boolean }).status === true;
            const hasStatus =
              body.status !== undefined ? body.status === true : wasStatus;
            await this.registerRuntimeSchema(before.tableName, settledFields, {
              hasStatus,
              localized: storesPerLanguage({ localized: isLocalized }),
              companionStatus: publishesPerLanguage({
                localized: isLocalized,
                status: hasStatus,
              }),
            });
          }
          return refused;
        }
      }

      // If the data table changed, persist the SQL migration. No Drizzle
      // `.ts` schema is written — the runtime regenerates it from the
      // dynamic_collections metadata, matching singles/components.
      if (updateArtifacts.migrationSQL) {
        if (writerDeps === undefined) {
          // A save applies whole or fails whole: in development the migration runs before anything is
          // recorded, so a change the database refuses leaves no file, an unchanged registry and
          // nothing reported as applied.
          if (this.isDevelopment()) {
            try {
              await pushUpdate();
            } catch (migrationError: unknown) {
              return errorToMetadataResult(
                migrationError,
                {
                  statusCode: 500,
                  defaultMessage: "The schema change could not be applied",
                },
                this.dialect
              );
            }
          }
          await this.fileManager.saveMigration(
            updateArtifacts.migrationSQL,
            updateArtifacts.migrationFileName!
          );
        }

        if (this.isDevelopment()) {
          try {
            // The companion may have just been dropped or reshaped by that migration, and a
            // `ready` verdict outlives the table it describes: for up to its TTL, concurrent
            // requests on this same process would keep querying a relation that is gone instead of
            // reading the restored main-table values. Forgotten unconditionally — the verdict is
            // re-resolved on demand, so discarding one that was still valid costs a probe, while
            // keeping one that is not costs correctness. The dispatcher disable paths already do
            // this; the metadata path drops through `runMigration` and did not.
            {
              const existing = await this.collectionService.getCollection(
                params.collectionName
              );
              const { forgetCompanionReadiness } = await import(
                "../../i18n/runtime/companion-readiness"
              );
              forgetCompanionReadiness(
                this.adapter,
                `${existing.tableName}_locales`
              );
            }
            // Get collection to access table name for verification
            const existingCollection =
              await this.collectionService.getCollection(params.collectionName);
            const tableExists = await this.adapter.tableExists(
              existingCollection.tableName
            );
            if (tableExists) {
              updateArtifacts.metadataUpdates.migrationStatus = "applied";
              // i18n: a localization enable/disable toggle changes the main table's column
              // shape (drops or restores translatable columns) even with no field edit, so the
              // runtime schema must be re-registered on a flag-only toggle too, not only when
              // `body.fields` is present.
              // Read from the row as it was before the save: the save writer may have written the
              // new switch with its files already, and the row read back would then hold it.
              const wasLocalizedNow =
                (before as { localized?: boolean }).localized === true;
              const isLocalizedNow =
                body.localized !== undefined
                  ? body.localized === true
                  : wasLocalizedNow;
              if (body.fields || wasLocalizedNow !== isLocalizedNow) {
                // Resolve hasStatus from the update payload, falling back
                // to the collection's existing flag so the runtime
                // schema descriptor matches the table the migration
                // just produced.
                const wasStatus =
                  (existingCollection as { status?: boolean }).status === true;
                const hasStatus =
                  body.status !== undefined ? body.status === true : wasStatus;
                await this.registerRuntimeSchema(
                  existingCollection.tableName,
                  // As stored, like the create: the save's own list when it changed the fields,
                  // else the registry's.
                  updateArtifacts.metadataUpdates.fields ??
                    (existingCollection.fields as FieldDefinition[]),
                  {
                    hasStatus,
                    // i18n: re-register the main table with where its translatable values now
                    // live and (re)register/drop the companion after the update, so the current
                    // process resolves them correctly without a restart. Under
                    // `experimental.perLanguageStorage` they stay per language whatever the toggle
                    // says, and only each language's own `_status` follows it.
                    localized: storesPerLanguage({ localized: isLocalizedNow }),
                    companionStatus: publishesPerLanguage({
                      localized: isLocalizedNow,
                      status: hasStatus,
                    }),
                  }
                );
              }
            } else {
              // Answered as the failure it is, never as an update that went through. Where the
              // save writer recorded the row with its files, it holds the change; otherwise no row
              // is written. The writer refuses before this when the table does not stand as its
              // file says (`recordWhatWasPushed`), so this is met without one.
              this.logger.error(
                `Table "${existingCollection.tableName}" not found after migration update`
              );
              return failureOf(
                new NextlyError({
                  code: "NEXTLY_MIGRATION_APPLY_FAILED",
                  // The table's name stays in the log, as storage details do.
                  publicMessage: writtenInSave
                    ? "The collection's table was not found after the schema change, though its migration and its record were saved."
                    : "The collection's table was not found after the schema change, so its record was left as it was.",
                  logContext: {
                    reason: "table-missing-after-update",
                    slug: params.collectionName,
                    tableName: existingCollection.tableName,
                  },
                })
              );
            }
          } catch (migrationError: unknown) {
            this.logger.error(
              `Migration update failed: ${migrationError instanceof Error ? migrationError.message : String(migrationError)}`
            );
            // Without the save writer nothing is recorded yet, so the update is answered as failed
            // with no row written. With it, the change and its row were recorded together, and
            // only this process's view of the table could not be brought up to them.
            // Without the save writer the change has been pushed and its migration saved by now,
            // so the row records them too, marked failed, as it always has: a row left on the old
            // fields would have a later save built from it drop the new column. The update is then
            // answered as the failure it is, with its code's status (`NEXTLY_MIGRATION_APPLY_FAILED`).
            if (!writtenInSave) {
              updateArtifacts.metadataUpdates.migrationStatus = "failed";
              loadFailure = new NextlyError({
                code: "NEXTLY_MIGRATION_APPLY_FAILED",
                publicMessage:
                  "The schema change and its migration were saved, but the server could not load the collection's new shape, so its record is marked failed.",
                logMessage:
                  migrationError instanceof Error
                    ? migrationError.message
                    : String(migrationError),
                logContext: {
                  reason: "update-not-brought-up",
                  slug: params.collectionName,
                },
                ...(migrationError instanceof Error
                  ? { cause: migrationError }
                  : {}),
              });
            }
          }

          // No on-disk hot-reload needed: registerRuntimeSchema above already
          // refreshed the in-memory Drizzle table from the new field list.
        }
      }

      // Database operation — DB errors map via NextlyError.fromDatabaseError.
      // The legacy override "Collection with this name already exists" is
      // dropped: the factory's generic "Resource already exists." satisfies
      // §13.8 and the slug stays in logContext via the underlying DbError
      // cause chain.
      let updated = updatedInSave;
      try {
        // The row and the stored schema version in one transaction
        // (`writeRegistryRows`), unless the save writer wrote it with its files.
        if (!writtenInSave) {
          updated = await writeRegistryRows(this.adapter, () =>
            this.collectionService.updateCollectionMetadata(
              params.collectionName,
              updateArtifacts.metadataUpdates
            )
          );
        }
      } catch (dbError: unknown) {
        return errorToMetadataResult(
          dbError,
          {
            statusCode: 500,
            defaultMessage: "Failed to update collection in database",
          },
          this.dialect
        );
      }

      if (loadFailure !== undefined) return failureOf(loadFailure);

      // Ensure CRUD permissions exist for the collection (idempotent)
      await this.seedPermissionsForCollection(params.collectionName);

      return {
        success: true,
        statusCode: 200,
        message: updateArtifacts.migrationSQL
          ? this.isDevelopment()
            ? "Collection updated! Database and schema changes applied successfully."
            : "Collection updated! Deploy and restart to apply changes."
          : "Collection metadata updated successfully.",
        data: updated,
      };
    } catch (error: unknown) {
      // Validation/file-system errors keep the legacy 400. NextlyError or
      // DbError instances pass through with their own status/message.
      return errorToMetadataResult(
        error,
        {
          statusCode: 400,
          defaultMessage: "Failed to update collection",
        },
        this.dialect
      );
    }
  }

  /**
   * Delete a collection, or several in one operation.
   * Generates drop migration, deletes schema file, and unregisters the collection.
   *
   * Refused before anything is removed while something outside the operation
   * depends on any of them: a field that points at one, a foreign key a plugin
   * or the app declares on one of their tables, or another owner's column,
   * index, foreign key or check on one of them (`collection-dependents`).
   * Collections deleted together are checked as one set, so two that point
   * only at each other can go, where deleting either alone is refused.
   *
   * The whole delete holds the schema lock (`withDeleteExcluded`).
   *
   * @param params - The collection to delete, and those deleted with it
   * @returns Deletion result
   */
  async deleteCollection(params: {
    collectionName: string;
    /** Collections deleted in the same operation, after `collectionName`. */
    together?: readonly string[];
    /**
     * Each collection's entries as its delete review showed them: counted again where the delete
     * holds the collections, and refused with nothing removed where one moved. Absent, none is
     * compared.
     */
    confirmedEntries?: readonly ConfirmedEntries[];
  }): Promise<MetadataServiceResult> {
    return this.withDeleteExcluded(
      `delete collection "${params.collectionName}"`,
      () => this.deleteCollectionExcluded(params)
    );
  }

  /**
   * Delete those of `collections` that can go, in one operation, and answer
   * which went and why each other one stayed (`collectionsThatCanGo`).
   *
   * Each is named by its slug with the id and creation time it had when it was
   * selected, so a collection made since under a deleted one's address is never
   * taken for it.
   * What is set aside is judged under the schema lock and before anything is
   * removed; the rest is then deleted as {@link deleteCollection} deletes
   * several. What concerns the whole operation still refuses it whole.
   *
   * @returns `data.deleted`, each as it was named, and `data.notDeleted`, each
   *   with its outcome and the code and message of why
   */
  async deleteCollectionsThatCanGo(params: {
    collections: readonly ChosenCollection[];
    /**
     * As {@link deleteCollection} takes them; absent, none is compared. One
     * whose count moved stays. Counted again once the rows are held, where one
     * that moved meanwhile refuses the delete whole.
     */
    confirmedEntries?: readonly ConfirmedEntries[];
    /** What the person deleting may know of; absent, everything. */
    readable?: ReadableOwnerSlugs;
  }): Promise<MetadataServiceResult> {
    return this.withDeleteExcluded(
      `delete ${params.collections.length} collections`,
      () => this.deleteThoseThatCanGo(params)
    );
  }

  /**
   * Run a delete holding the schema lock throughout: the rows it reads, the
   * dependents it asks about, the teardown and the drop. Each of those reads
   * describes storage a migration could be moving, and the delete acts on what
   * they found.
   */
  private withDeleteExcluded(
    label: string,
    work: () => Promise<MetadataServiceResult>
  ): Promise<MetadataServiceResult> {
    return withSchemaChangeExcluded(
      {
        adapter: this.adapter,
        logger: this.logger,
        label,
        migrationsDir: this.builderSave?.migrationsDir,
        // The table drop runs here only in development; elsewhere the delete writes a drop
        // migration and removes rows. Its one DDL outside development, dropping a localized
        // collection's translations table, still runs under the lock wherever the lock table
        // exists; a path that otherwise issues no DDL does not create it.
        issuesDdl: this.isDevelopment(),
      },
      work
    );
  }

  private async deleteThoseThatCanGo(
    params: Parameters<
      CollectionMetadataService["deleteCollectionsThatCanGo"]
    >[0]
  ): Promise<MetadataServiceResult> {
    const { collections: chosen, confirmedEntries, readable } = params;
    try {
      const [
        { collectionsThatCanGo },
        { entriesMoved },
        { databaseDependentsSources, unreadableFieldsRefusal },
        { collectionOwnTables },
      ] = await Promise.all([
        import("./collections-that-can-go"),
        import("./collection-entry-counts"),
        import("./collection-dependents"),
        import("../../schema/services/field-column-descriptor"),
      ]);
      // Rows another process changed can be served from memory for a moment, and
      // whether each collection is still there is judged from them.
      clearRegistryRowCache();
      const { going, staying } = await collectionsThatCanGo({
        chosen,
        load: slug => this.registeredRow(slug),
        tablesOf: (row, slug) => {
          // As for a delete of it alone: a stored field list that is not a list
          // names no junction tables, so what depends on them would go unasked.
          if (row.fields != null && !Array.isArray(row.fields)) {
            throw unreadableFieldsRefusal(
              chosen.map(each => each.slug),
              slug
            );
          }
          return collectionOwnTables(row.tableName, row.fields ?? []);
        },
        sources: databaseDependentsSources(this.adapter, () =>
          Promise.resolve(getActiveExtensionSchema(this.dialect))
        ),
        moved: collections =>
          entriesMoved(
            this.adapter,
            collections.map(({ slug, row }) => ({
              slug,
              tableName: row.tableName,
            })),
            confirmedEntries,
            this.dialect
          ),
        ownTablesInUse: collections =>
          this.ownTablesInUse(
            collections.map(({ slug, row }) => ({
              slug,
              tableName: row.tableName,
            })),
            readable
          ),
        ...(readable === undefined ? {} : { readable }),
      });
      const { shared, left } = await this.removeThoseGoing(
        going.map(({ chosen: { slug }, row }) => ({ slug, collection: row })),
        confirmedEntries
      );
      const whole = going.filter(({ chosen: { slug } }) => !left.has(slug));
      return {
        success: true,
        statusCode: 200,
        message: bulkDeleteMessage(whole.length, chosen.length),
        data: {
          deleted: whole.map(({ chosen: { id, slug }, row }) => ({
            id,
            slug,
            ...sharedTablesOf(
              shared,
              collectionOwnTables(row.tableName, row.fields ?? [])
            ),
          })),
          notDeleted: [
            ...staying.map(({ chosen: { id, slug }, outcome, reason }) => ({
              id,
              slug,
              outcome,
              code: String(reason.code),
              message: reason.publicMessage,
            })),
            ...going.flatMap(({ chosen: { id, slug } }) => {
              const stop = left.get(slug);
              return stop === undefined ? [] : [{ id, ...stop }];
            }),
          ],
        },
      };
    } catch (error: unknown) {
      return errorToMetadataResult(
        error,
        { statusCode: 500, defaultMessage: "Failed to delete the collections" },
        this.dialect
      );
    }
  }

  /**
   * Remove the collections of a bulk delete that can go, and answer what a stop part-way left of
   * each, by its slug. A failure that concerns them all, with nothing removed, is thrown.
   */
  private async removeThoseGoing(
    going: ReadonlyArray<{ slug: string; collection: DeletedCollectionRow }>,
    confirmedEntries: readonly ConfirmedEntries[] | undefined
  ): Promise<{
    shared: SharedCompanions | undefined;
    left: ReadonlyMap<string, LeftByStop>;
  }> {
    if (going.length === 0) return { shared: undefined, left: new Map() };
    const bySlug = (left: readonly LeftByStop[]) =>
      new Map(left.map(each => [each.slug, each]));
    try {
      const { shared, stopped } = await this.removeJudged(
        going,
        confirmedEntries
      );
      if (stopped !== undefined) this.logStop(stopped.refusal);
      return { shared, left: bySlug(stopped?.left ?? []) };
    } catch (error) {
      const { leftIncomplete } = await import("./stopped-delete");
      const left = leftIncomplete(
        error,
        going.map(({ slug }) => slug)
      );
      // Said only of collections that are still listed: a connection lost as their rows were
      // committed fails the same way, with every one of them gone.
      if (left === undefined || !(await this.allRegistered(going))) throw error;
      this.logStop(error);
      return { shared: undefined, left: bySlug(left) };
    }
  }

  /** Whether each of `collections` is registered; false where that can't be read. */
  private async allRegistered(
    collections: readonly { slug: string }[]
  ): Promise<boolean> {
    try {
      const rows = await Promise.all(
        collections.map(({ slug }) => this.registeredRow(slug))
      );
      return rows.every(row => row !== null);
    } catch {
      return false;
    }
  }

  /** The answer to a bulk delete that stopped says what to do; the log keeps what stopped it. */
  private logStop(error: unknown): void {
    const said = NextlyError.is(error) ? error.logMessage : undefined;
    this.logger.error(
      `A bulk collection delete stopped part-way: ${said ?? (error instanceof Error ? error.message : String(error))}`
    );
  }

  /** A collection's registry row, or null where none is registered. */
  private async registeredRow(
    slug: string
  ): Promise<DeletedCollectionRow | null> {
    try {
      return (await this.collectionService.getCollection(
        slug
      )) as DeletedCollectionRow;
    } catch (error) {
      if (NextlyError.isNotFound(error)) return null;
      throw error;
    }
  }

  /**
   * Hold collection `slug`'s registry row for share inside `tx` until it
   * ends, and answer whether the collection exists. A delete of the
   * collection holds the row for update before it removes anything, so the
   * two take turns: see `holdCollectionsIn`.
   */
  async holdCollectionIn(
    tx: TransactionContext,
    slug: string
  ): Promise<boolean> {
    const { existing } = await this.collectionService.holdCollectionsIn(
      tx,
      [slug],
      "share"
    );
    return existing.includes(slug);
  }

  /**
   * Hold entry `entryId` of collection `slug` for share inside `tx` until it
   * ends, and answer whether it is there. A delete of the entry locks its row
   * for update before it removes it, and runs its in-transaction handlers
   * after, so the two take turns: a write holding the row commits before the
   * delete goes on, and the delete's handlers see what it wrote, or the write
   * waits for the delete and is told the entry is gone. On SQLite, with one
   * writer at a time, the row is only read. A collection that is not
   * registered holds no entry.
   *
   * The collection is held first, as `holdCollectionIn` holds it. A
   * collection delete locks the registry row, not its entries' rows, before
   * it runs its in-transaction handlers (`onCollectionDelete`), so holding
   * the entry's row alone would let those handlers run before the write has
   * stored what names the entry, and miss it. Held first, the registry row
   * makes the write and a collection delete take turns too, and the record
   * the entry's table is named by is read only once the collection can no
   * longer go.
   *
   * Every read runs on `tx`'s connection, so a pool of one connection is not
   * asked for a second one while the transaction holds it.
   */
  async holdEntryIn(
    tx: TransactionContext,
    slug: string,
    entryId: string
  ): Promise<boolean> {
    if (!(await this.holdCollectionIn(tx, slug))) return false;
    let collection: unknown;
    try {
      // Routed onto `tx`: the registry read otherwise takes a pooled
      // connection, which on a pool of one waits for the very connection
      // this transaction holds.
      collection = await runReadsInTransaction(tx, () =>
        this.collectionService.getCollection(slug)
      );
    } catch (error) {
      if (NextlyError.isNotFound(error)) return false;
      throw error;
    }
    const rows = await tx.select<{ id: unknown }>(
      collectionTableName(collection, slug),
      {
        columns: ["id"],
        where: { and: [{ column: "id", op: "=", value: entryId }] },
        forShare: true,
      }
    );
    return rows.length > 0;
  }

  private async deleteCollectionExcluded(
    params: Parameters<CollectionMetadataService["deleteCollection"]>[0]
  ): Promise<MetadataServiceResult> {
    try {
      // Loaded when a delete runs, not with the service: everything that
      // constructs the service would otherwise load the delete's readers.
      const [
        {
          assertNothingDependsOn,
          databaseDependentsSources,
          unreadableFieldsRefusal,
        },
        { collectionOwnTables },
      ] = await Promise.all([
        import("./collection-dependents"),
        import("../../schema/services/field-column-descriptor"),
      ]);
      const slugs = [
        ...new Set([params.collectionName, ...(params.together ?? [])]),
      ];
      const collections: DeletedCollectionRow[] = [];
      for (const slug of slugs) {
        collections.push(
          (await this.collectionService.getCollection(
            slug
          )) as DeletedCollectionRow
        );
      }

      // A collection defined in code is the code's to remove: deleted here,
      // the next start would create it again, empty. Refused for the whole
      // set, before anything else is asked or removed, as the registry's own
      // delete refuses it.
      for (const [index, collection] of collections.entries()) {
        if (collection.locked === true || collection.locked === 1) {
          throw NextlyError.definedInCode({
            thing: "collection",
            change: "delete",
            logContext: {
              reason: "collection-locked-delete",
              slug: slugs[index],
            },
          });
        }
      }

      // A stored field list that is not a list names no junction tables, so
      // what depends on them would go unasked: refused as unreadable fields.
      const unreadable = slugs.findIndex(
        (_, index) =>
          collections[index].fields != null &&
          !Array.isArray(collections[index].fields)
      );
      if (unreadable !== -1) {
        throw unreadableFieldsRefusal(slugs, slugs[unreadable]);
      }

      // Before anything is torn down, and for the whole set, so a refusal
      // leaves every collection exactly as it was. The extension schema is the
      // one this process published at boot or on its last reload.
      await assertNothingDependsOn(
        slugs.map((slug, index) => ({
          slug,
          tables: collectionOwnTables(
            collections[index].tableName,
            collections[index].fields ?? []
          ),
        })),
        databaseDependentsSources(this.adapter, () =>
          Promise.resolve(getActiveExtensionSchema(this.dialect))
        )
      );
      const [inUse] = (
        await this.ownTablesInUse(
          slugs.map((slug, index) => ({
            slug,
            tableName: collections[index].tableName,
          }))
        )
      ).values();
      if (inUse !== undefined) throw inUse;

      const { shared, stopped } = await this.removeJudged(
        slugs.map((slug, index) => ({ slug, collection: collections[index] })),
        params.confirmedEntries
      );
      if (stopped !== undefined) throw stopped.refusal;

      return {
        success: true,
        statusCode: 200,
        message:
          slugs.length === 1
            ? "Collection deleted! Restart the app to complete removal."
            : "Collections deleted! Restart the app to complete removal.",
        data: {
          deleted: true,
          ...sharedTablesOf(shared),
        },
      };
    } catch (error: unknown) {
      // Default 404 mirrors the original behaviour for "collection not found";
      // NextlyError instances flowing up from the registry already carry the
      // right status (404, 403 for locked collections, etc.).
      return errorToMetadataResult(
        error,
        {
          statusCode: 404,
          defaultMessage: "Failed to delete collection",
        },
        this.dialect
      );
    }
  }

  /**
   * Remove collections judged as one set, nothing outside which depends on any of them. Answers
   * which of their tables something outside names too, and what became of each.
   */
  private async removeJudged(
    judged: ReadonlyArray<{ slug: string; collection: DeletedCollectionRow }>,
    confirmedEntries: readonly ConfirmedEntries[] | undefined
  ): Promise<{ shared: SharedCompanions; stopped?: StoppedDelete }> {
    const { dropOrder } = await import("./collection-drop-order");
    const shared = await this.sharedCompanions(judged);
    const keeps = new Set(shared.stays.keys());
    // Holder first, so no database refuses a drop over a key another
    // member of the set still holds; refused here, still before anything
    // is removed, when no such order exists (`collection-drop-order`). A key
    // to a renamed member references the table it kept, which the registry
    // names, so the keys are described against the registry's tables.
    // The keys each table really carries, as the database reports them: a relationship the
    // admin made now has one, one made before it was keyed has none (which orders nothing and
    // is no cycle), and an older key points where the database says, whatever its field reads.
    const heldKeys = await Promise.all(
      judged.map(({ collection }) =>
        this.collectionService.heldRelationshipKeys(collection.tableName)
      )
    );
    const order = dropOrder(
      judged.map(({ slug, collection }, index) => ({
        slug,
        tableName: collection.tableName,
        keys: heldKeys[index],
      }))
    );
    const ordered = order.map(index => ({
      ...judged[index],
      keeps,
      shared,
    }));
    const stopped = await this.removeTogether(ordered, confirmedEntries);
    return { shared, ...(stopped === undefined ? {} : { stopped }) };
  }

  /**
   * Why each of `going` whose own table something outside them really stores in too can't be
   * deleted, by its slug: the table would go with what the other keeps in it.
   */
  private async ownTablesInUse(
    going: readonly { slug: string; tableName: string }[],
    readable?: ReadableOwnerSlugs
  ): Promise<ReadonlyMap<string, NextlyError>> {
    const [{ ownTablesOthersUse }, { ownTableInUseRefusal }] =
      await Promise.all([
        import("../../schema/ownership/shared-companions"),
        import("./own-table-in-use"),
      ]);
    const inUse = await ownTablesOthersUse({
      adapter: this.adapter,
      logger: this.logger,
      going,
    });
    const refusals = new Map<string, NextlyError>();
    for (const { slug, tableName } of going) {
      const found = inUse.get(tableName);
      if (found === undefined) continue;
      refusals.set(
        slug,
        await ownTableInUseRefusal(slug, tableName, found, readable)
      );
    }
    return refusals;
  }

  /** What becomes of the tables of the collections `going` that something else names too. */
  private async sharedCompanions(
    going: ReadonlyArray<{ slug: string; collection: DeletedCollectionRow }>,
    /** What it reads through: the delete's transaction, once it holds the rows. */
    adapter: SharedCompanionsAdapter = this.adapter
  ): Promise<SharedCompanions> {
    const { sharedCompanionsOf } = await import(
      "../../schema/ownership/shared-companions"
    );
    return sharedCompanionsOf({
      adapter,
      logger: this.logger,
      going: going.map(({ slug, collection }) => ({
        entityType: "collection" as const,
        entitySlug: slug,
        table: collection.tableName,
        fields: collection.fields ?? [],
      })),
    });
  }

  /**
   * Refuses the delete, before it removes anything, where what uses its translations and link
   * tables is no longer what its files were written from. Asked again once the rows are held: the
   * schema lock keeps a save out meanwhile, but not where its table is missing, as on a database
   * only migrations change, and there the translations table goes with this delete at once.
   */
  private async refuseSharingChanged(
    ordered: readonly RemovedCollection[],
    adapter: TeardownAdapter
  ): Promise<void> {
    const now = await this.sharedCompanions(ordered, adapter);
    const decided = ordered[0].shared;
    // What becomes of a table and because of whom: the answer names both.
    const said = (shared: SharedCompanions, table: string) =>
      JSON.stringify([
        shared.stays.get(table) ?? null,
        shared.goes.get(table) ?? null,
      ]);
    const changed = [
      ...new Set(
        [decided, now].flatMap(shared => [
          ...shared.stays.keys(),
          ...shared.goes.keys(),
        ])
      ),
    ].filter(table => said(decided, table) !== said(now, table));
    if (changed.length === 0) return;
    throw NextlyError.conflict({
      reason: "state",
      message: `What uses ${changed.map(table => `the table "${table}"`).join(", ")} changed while ${ordered.map(({ slug }) => `"${slug}"`).join(", ")} ${ordered.length === 1 ? "was" : "were"} being deleted. Nothing was removed: try again.`,
      logContext: {
        reason: "collection-delete-sharing-changed",
        tables: changed,
      },
    });
  }

  /**
   * Remove what other tables hold for a collection that nothing outside its
   * operation depends on, before its tables go: its field-group values and
   * its translations. Through `adapter`, which is the delete's transaction.
   */
  private async tearDownStoredWithIt(
    { slug, collection, keeps }: RemovedCollection,
    adapter: TeardownAdapter
  ): Promise<void> {
    // Embedded component instances live in `comp_<slug>` tables keyed by a plain
    // `_parent_table` string with no FK, so dropping this collection's table cascades
    // nothing and would strand every instance. Sweep them (and any nested instances)
    // before the drop.
    await teardownEntityComponentData({
      adapter,
      parentTable: collection.tableName,
    });

    // Tear down the localization artifacts in-process, before the main table goes.
    // Unlike the main-table drop below this is not deferred to `nextly migrate`: the
    // companion holds an FK to `<main>.id` so dropping the child first is safe in every
    // environment, and the shared-archive purge is DML that no migration file should
    // carry (the archive table is created lazily and may not exist).
    await teardownEntityI18n({
      kind: "collection",
      adapter,
      slug,
      tableName: collection.tableName,
      keepsTable: keeps.has(`${collection.tableName}_locales`),
    });
  }

  /**
   * Remove the collections deleted together, in drop order: all of them or,
   * where the database can undo a table drop, none.
   *
   * What can fail without removing anything runs first: the drop migration is
   * written before anything is torn down. One transaction then runs each
   * plugin's collection-delete handler (`ctx.hooks.onCollectionDelete`), which
   * removes what the plugin holds for the collections, then removes every
   * collection's field-group values and translations, runs the drop in
   * development, and removes the registry rows, so a failure part-way leaves
   * the earlier collections as they were, and the migration written for the
   * delete is withdrawn. PostgreSQL and SQLite undo the table drops with the
   * rest. MySQL commits each table drop as it runs, and what ran before it:
   * there the registry rows, removed last and all or none, keep every
   * collection registered, and deleting again finishes it, the
   * teardowns finding nothing left where they had run. What this process
   * remembers about each collection is forgotten only once the delete has
   * committed.
   */
  private async removeTogether(
    ordered: readonly RemovedCollection[],
    confirmedEntries: readonly ConfirmedEntries[] | undefined
  ): Promise<StoppedDelete | undefined> {
    const deps = this.saveDeps();
    if (deps !== undefined) {
      return this.removeThroughWriter(ordered, deps, confirmedEntries);
    }
    const { splitStatements } = await import(
      "../../schema/pipeline/sql-statement-utils"
    );
    const drop = this.dropMigrationFor(ordered);
    await this.fileManager.saveDropMigration(
      drop.migrationSQL,
      drop.migrationFileName
    );
    let unregistered: Map<string, UnregisteredCollectionRow>;
    try {
      // Development drops the tables now, in the delete's transaction;
      // elsewhere `nextly migrate` applies the file.
      unregistered = await this.removeRegistered(
        ordered,
        this.isDevelopment() ? splitStatements([drop.migrationSQL]) : [],
        confirmedEntries
      );
    } catch (error) {
      await this.withdrawDropMigration(drop.migrationFileName);
      throw error;
    }
    for (const { slug, collection } of ordered) {
      await this.forgetDeleted(
        slug,
        collection,
        unregistered.get(slug) ?? { removed: 0, expire: undefined }
      );
    }
    return undefined;
  }

  /**
   * One transaction removing what the collections deleted together hold, and
   * their registry rows; what each row's removal found is returned. The rows
   * are held for update to the end, and must be the rows loaded; the plugins'
   * collection-delete handlers run before any DDL; then each collection's
   * field-group values and translations go, then `drops` (the delete's own
   * table drops, where it runs them here), then the registry rows. A failure
   * is refused as `collectionDeleteFailure` words it, with whether MySQL may
   * have committed part of it.
   */
  private async removeRegistered(
    ordered: readonly RemovedCollection[],
    drops: readonly string[],
    confirmedEntries: readonly ConfirmedEntries[] | undefined
  ): Promise<Map<string, UnregisteredCollectionRow>> {
    const [
      { teardownAdapterIn },
      { runCollectionDeleteHandlers },
      { getActiveHookRegistry },
      { collectionDeleteFailure },
      { refuseEntriesChanged },
    ] = await Promise.all([
      import("./teardown-adapter-in-transaction"),
      import("./collection-delete-plugins"),
      import("../../../hooks/hook-registry"),
      import("./collection-delete-failure"),
      import("./collection-entry-counts"),
    ]);
    const { deleteTransactionInTries } = await import(
      "./delete-transaction-tries"
    );
    // What each registry row's removal found, read after the commit.
    const unregistered = new Map<string, UnregisteredCollectionRow>();
    const slugs = ordered.map(({ slug }) => slug);
    // Set before the first statement that can be DDL (the translations
    // teardown can drop a table): until then a failure on MySQL has
    // committed nothing, and is answered as on the other dialects.
    let ddlStarted = false;
    // The plugins' handler calls the current try made: a try that made any, then ended waiting
    // for a busy table, is not run again, since a handler may act outside the database.
    let handlerCalls = 0;
    try {
      // In tries for a busy table on PostgreSQL and SQLite: a try whose wait for a held table
      // ended rolled back whole, and the next runs all of it again, unless it ran a plugin's
      // handler. MySQL runs it once, as before.
      await deleteTransactionInTries(
        this.adapter,
        `delete ${slugs.length === 1 ? "collection" : "collections"} ${slugs.map(slug => JSON.stringify(slug)).join(", ")}`,
        line => this.logger.warn(line),
        async tx => {
          handlerCalls = 0;
          // The registry rows first, held for update to the end: a write that
          // must not outlive a collection holds its row for share
          // (`holdCollectionsIn`), so it either commits before the plugins'
          // handlers below read what to remove, or waits and finds the
          // collection gone.
          const hold = await this.collectionService.holdCollectionsIn(
            tx,
            slugs,
            "update"
          );
          // Released once the last statement below has run, failed or not: on
          // MySQL the hold outlives the first table drop's commit only through
          // it, and it belongs to this connection, which the transaction hands
          // back next.
          try {
            // The rows held must be the rows loaded: a slug deleted and created
            // again since names a new collection, which this delete must not
            // touch. Refused here, before anything is removed.
            assertHeldAsLoaded(ordered, hold);
            // The entries the person confirmed deleting, counted again here, while the rows are
            // held and before any plugin's handler or DDL runs: an entry write holds its
            // collection's row for share, so none lands between this count and the removal, and
            // a writer's files drop tables no write can reach once the rows are gone.
            await refuseEntriesChanged(
              tx,
              ordered.map(({ slug, collection }) => ({
                slug,
                tableName: collection.tableName,
              })),
              confirmedEntries,
              this.dialect
            );
            await this.refuseSharingChanged(
              ordered,
              teardownAdapterIn(this.adapter, tx)
            );
            // The plugins' handlers next: what they remove is plain rows, so
            // here, before any DDL, a handler that throws rolls the whole
            // delete back on every dialect, MySQL included, whose table drops
            // below commit what ran before them.
            // Counted as each call begins, so one that then throws, its own wait for a busy
            // table included, still counts.
            await runCollectionDeleteHandlers(
              getActiveHookRegistry(),
              slugs,
              tx,
              () => {
                handlerCalls += 1;
              }
            );
            // Marked at the first statement that can commit on MySQL, not
            // before the teardown that may issue none: a failure before it
            // rolls everything back, and keeps its own error.
            const teardownAdapter = noticingDdl(
              teardownAdapterIn(this.adapter, tx),
              () => {
                ddlStarted = true;
              }
            );
            for (const removed of ordered) {
              await this.tearDownStoredWithIt(removed, teardownAdapter);
            }
            for (const statement of drops) {
              ddlStarted = true;
              await tx.execute(statement);
            }
            // MySQL committed what ran before each table drop, and each statement since on its own.
            // The rows go in a transaction opened again here, so a failure at any of them leaves
            // every collection listed, and deleting them again finishes.
            if (ddlStarted && this.dialect === "mysql") {
              const { startMysqlTransaction } = await import(
                "../../schema/migrate/mysql-transaction-start"
              );
              await startMysqlTransaction(
                this.adapter.getCapabilities().transactionIsolation?.level,
                statement => tx.execute(statement)
              );
            }
            for (const { slug } of ordered) {
              unregistered.set(
                slug,
                await this.collectionService.unregisterCollectionIn(tx, slug)
              );
            }
          } finally {
            // A release that fails means the connection is gone, and its locks
            // with it; the delete's own outcome is what the caller is told.
            await hold.release().catch(() => undefined);
          }
        },
        { ranUnknownCode: () => handlerCalls > 0 }
      );
    } catch (error) {
      // On MySQL a registry row can have gone before the failure, so the
      // cached rows are not trusted either way.
      clearRegistryRowCache();
      throw collectionDeleteFailure(error, slugs, {
        dialect: this.dialect,
        ddlStarted,
      });
    }
    return unregistered;
  }

  /**
   * Remove the collections deleted together through the Builder save writer.
   * The history checks `nextly migrate` runs first refuse the delete before
   * anything is written. Then, in drop order, each collection's definition
   * goes and its drop migration is written, with its junction tables' drops,
   * and nothing runs: a failure writing one withdraws every file and puts the
   * definition back, with nothing torn down. One transaction then removes every
   * collection's field-group values, translations and registry row, as without
   * the writer, and a failure there withdraws the files too: the collections
   * still stand. Last, in development, each file runs as `nextly migrate` runs
   * it; a failure there keeps that file and those after it, which `nextly migrate`
   * finishes from, since the registry rows are gone already. That stop is
   * returned, with what it left of each collection.
   */
  private async removeThroughWriter(
    ordered: readonly RemovedCollection[],
    deps: CollectionSaveDeps,
    confirmedEntries: readonly ConfirmedEntries[] | undefined
  ): Promise<StoppedDelete | undefined> {
    const { checkSaveHistory, prepareCollectionSave, undoThenThrow } =
      await loadCollectionSave();
    await checkSaveHistory(deps);
    // Every junction of the collections deleted together goes in the first
    // file, before any of their tables: a junction links two of them, and
    // dropping either table first would leave its rows pointing at nothing.
    const junctions = await Promise.all(
      ordered.map(
        async ({ collection, keeps }) =>
          (
            await this.collectionService.writerRelations(
              collection.tableName,
              collection.fields ?? [],
              [],
              keeps
            )
          ).junctions
      )
    );
    const allJunctions = {
      up: junctions.flatMap(j => j.up),
      down: junctions.flatMap(j => j.down),
    };
    const prepared: PreparedCollectionSave[] = [];
    // Withdrawn newest first, so the definition ends as it was before the first.
    // Withdrawn newest first, so the definition ends as it was before the
    // first; a withdrawal that fails names the files it may have left.
    const withdrawAllThenThrow = (error: unknown) =>
      undoThenThrow(
        error,
        [...prepared].reverse().map(save => ({
          files: save.files,
          undo: () => save.withdraw(),
        }))
      );
    try {
      for (const [index, { slug, collection, keeps }] of ordered.entries()) {
        prepared.push(
          await prepareCollectionSave(
            deps,
            {
              slug,
              previous: definitionOfRow(slug, collection),
              entity: null,
              change: "delete",
              removedTogether: ordered
                .map(other => other.slug)
                .filter(other => other !== slug),
              junctions: index === 0 ? allJunctions : { up: [], down: [] },
              keepsTables: keeps,
            },
            { historyChecked: true }
          )
        );
      }
    } catch (error) {
      return withdrawAllThenThrow(error);
    }
    // The registry rows and what the collections hold go next, as without
    // the writer; the tables are dropped by the files written above.
    let unregistered: Map<string, UnregisteredCollectionRow>;
    try {
      unregistered = await this.removeRegistered(ordered, [], confirmedEntries);
    } catch (error) {
      return withdrawAllThenThrow(error);
    }
    // The rows are gone, so what follows a delete follows now: a drop file that fails below leaves a
    // table, never a deleted collection's permissions or its cached reads.
    for (const { slug, collection } of ordered) {
      await this.forgetDeleted(
        slug,
        collection,
        unregistered.get(slug) ?? { removed: 0, expire: undefined }
      );
    }
    for (const [at, save] of prepared.entries()) {
      try {
        await save.run();
      } catch (error) {
        const { stoppedAtDropFile } = await import("./stopped-delete");
        return stoppedAtDropFile({
          error,
          slugs: ordered.map(({ slug }) => slug),
          at,
          resolveFirst: await this.attemptLeft(deps, save.files, error),
        });
      }
    }
    return undefined;
  }

  /**
   * The one of a collection's `files` whose failed attempt must be settled before `nextly migrate`
   * runs, or undefined: asked by the check it makes itself, which passed before the delete began. On
   * MySQL it refuses a file of several statements even where the first had nothing left to drop.
   * Where the check can't be made, the failure's own account decides, and the drop file is the last.
   */
  private async attemptLeft(
    deps: CollectionSaveDeps,
    files: readonly string[],
    error: unknown
  ): Promise<string | undefined> {
    const { checkSaveHistory, partlyApplied } = await loadCollectionSave();
    try {
      await checkSaveHistory(deps);
      return undefined;
    } catch (refusal) {
      const { attemptedFilesOf } = await import("./stopped-delete");
      const attempted = attemptedFilesOf(refusal);
      const last = files.at(-1);
      if (attempted !== undefined) {
        return files.find(file => attempted.includes(file)) ?? last;
      }
      return partlyApplied(error) ? last : undefined;
    }
  }

  /** The writer's dependencies for a save here, when a writer is set up. */
  private saveDeps(): CollectionSaveDeps | undefined {
    return this.builderSave === undefined
      ? undefined
      : {
          ...this.builderSave,
          adapter: this.adapter,
          logger: this.logger,
          applies: this.isDevelopment(),
        };
  }

  /**
   * The drop migration of the collections deleted together, in drop order, as
   * ONE file: the durable record `nextly migrate` applies in non-dev/deploy
   * flows, and one file is applied in exactly the order development runs it.
   */
  private dropMigrationFor(ordered: readonly RemovedCollection[]): {
    migrationSQL: string;
    migrationFileName: string;
  } {
    // With the fields, so the collections' own many-to-many junctions go too.
    // A single collection's file is the one its delete has always written.
    const [only] = ordered;
    return ordered.length === 1
      ? this.collectionService.generateDropTableMigration(
          only.slug,
          only.collection.tableName,
          only.collection.fields ?? [],
          only.keeps
        )
      : this.collectionService.generateDropTablesMigration(
          ordered.map(({ slug, collection }) => ({
            collectionName: slug,
            tableName: collection.tableName,
            fields: collection.fields ?? [],
          })),
          only.keeps
        );
  }

  /**
   * Withdraw the drop migration of a delete that failed. A file that cannot
   * be removed is logged rather than thrown, so the delete's own failure is
   * what the caller sees: left in place, the next `nextly migrate` would drop
   * the tables of collections that are still registered.
   */
  private async withdrawDropMigration(
    migrationFileName: string
  ): Promise<void> {
    try {
      await this.fileManager.removeDropMigration(migrationFileName);
    } catch (error) {
      this.logger.error(
        `A failed collection delete could not remove its drop migration ${migrationFileName}. Remove it before the next \`nextly migrate\`, which would otherwise drop tables of collections that are still registered: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  /**
   * Once the delete has committed: forget, in this process, what it removed
   * (the registry row's caches, the translations table's readiness, which the
   * teardown recorded against the transaction rather than this adapter), and
   * remove the collection's permissions, a cleanup that warns rather than
   * fails.
   */
  private async forgetDeleted(
    slug: string,
    collection: DeletedCollectionRow,
    unregistered: UnregisteredCollectionRow
  ): Promise<void> {
    await this.collectionService.forgetUnregisteredCollection(
      slug,
      unregistered
    );
    const [{ forgetCompanionReadiness }, { deleteResourcePermissions }] =
      await Promise.all([
        import("../../i18n/runtime/companion-readiness"),
        import("./delete-resource-permissions"),
      ]);
    forgetCompanionReadiness(this.adapter, `${collection.tableName}_locales`);
    await deleteResourcePermissions({
      service: this.permissionSeedService,
      slug,
      kind: "collection",
      logger: this.logger,
    });
  }
}

/**
 * A deleted collection as the definition records it, read from its registry
 * row, whose fields the definition holds as stored: what the delete's
 * migration is generated from.
 */
function definitionOfRow(
  slug: string,
  row: DeletedCollectionRow
): UiSchemaEntity {
  return {
    slug,
    labels: row.labels ?? { singular: slug, plural: slug },
    fields: row.fields ?? [],
  };
}

/** What a bulk delete says it did, for the list to show. */
function bulkDeleteMessage(deleted: number, asked: number): string {
  const noun = asked === 1 ? "collection" : "collections";
  return deleted === asked
    ? `Deleted ${deleted} ${noun}.`
    : `Deleted ${deleted} of ${asked} ${noun}.`;
}

/** A statement that changes the schema: on MySQL it commits what ran before it. */
const DDL_STATEMENT = /^\s*(drop|alter|create|truncate|rename)\b/i;

/**
 * Refuse a delete whose held registry rows are not the rows it loaded.
 *
 * The rows are loaded before the delete takes its hold, so another delete can
 * remove one in between, and a create can register the slug again. The row
 * the hold then finds is a different collection, or none, and the delete,
 * working from what it loaded, would remove that collection's plugin rows and
 * registry row. Told by the id and by when it was created, since the Builder
 * gives both the same id. A row loaded without an id is compared by its presence
 * alone, and a creation time neither reading gives is not compared.
 */
function assertHeldAsLoaded(
  ordered: ReadonlyArray<{ slug: string; collection: DeletedCollectionRow }>,
  held: {
    ids: ReadonlyMap<string, string>;
    createdAts: ReadonlyMap<string, unknown>;
  }
): void {
  const changed = ordered
    .filter(({ slug, collection }) => {
      const id = held.ids.get(slug);
      if (id === undefined) return true;
      const was = creationSecond(collection.createdAt);
      const is = creationSecond(held.createdAts.get(slug));
      if (!Number.isNaN(was) && !Number.isNaN(is) && was !== is) return true;
      // A registry id is a string or a number; anything else was loaded
      // without one and is compared by its presence alone.
      const loaded = collection.id;
      return (
        (typeof loaded === "string" || typeof loaded === "number") &&
        String(loaded) !== id
      );
    })
    .map(({ slug }) => slug);
  if (changed.length === 0) return;
  throw NextlyError.conflict({
    reason: "state",
    message: `${changed.map(slug => `"${slug}"`).join(", ")} changed while it was being deleted. Nothing was removed: refresh and delete it again.`,
    logContext: {
      reason: "collection-delete-row-replaced",
      collections: changed,
    },
  });
}

/**
 * `adapter`, telling `onDdl` before each schema-changing statement its
 * `executeQuery` runs, so a delete knows whether anything it did may have
 * been committed before it failed.
 */
function noticingDdl<A extends object>(adapter: A, onDdl: () => void): A {
  return new Proxy(adapter, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      if (property !== "executeQuery") return value.bind(target);
      return (statement: unknown, ...rest: unknown[]) => {
        if (typeof statement === "string" && DDL_STATEMENT.test(statement)) {
          onDdl();
        }
        return Reflect.apply(value, target, [statement, ...rest]);
      };
    },
  });
}

/**
 * After a collection save this service made, its workflow takes effect in this process
 * (`refreshAfterBuilderSave`): the one place every collection create and update reaches, the
 * Builder's, the exported services' and plugins' alike, so none has to ask for it and none asks
 * twice. Called holding the save's schema lock. Nothing where the save was refused.
 */
async function workflowsFollowSave(
  result: MetadataServiceResult,
  body: { workflow?: string | null },
  slug: string
): Promise<void> {
  if (!result.success) return;
  const saved = result.data;
  await (
    await import("../../dynamic-collections/services/builder-workflow-refresh")
  ).refreshAfterBuilderSave(body, {
    kind: "collection",
    slug,
    workflow:
      saved !== null && !Array.isArray(saved)
        ? (saved as { workflow?: unknown }).workflow
        : undefined,
  });
}
