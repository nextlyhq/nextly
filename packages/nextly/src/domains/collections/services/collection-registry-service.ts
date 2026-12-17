/**
 * Collection Registry Service
 *
 * Manages the `dynamic_collections` metadata table for both code-first
 * and UI-created collections. Provides schema hash-based change detection
 * for code-first collection syncing.
 *
 * Extends BaseRegistryService for shared CRUD, migration tracking, and utility patterns.
 *
 * @module services/collections/collection-registry-service
 * @since 1.0.0
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { toDbError } from "../../../database/errors";
// PR 4 migration: replaced legacy ServiceError throws with the unified
// NextlyError API. Public messages follow §13.8 — generic, no identifiers,
// no constraint hints — and identifying detail moves to logContext.
import type { PermissionSeedService } from "../../../domains/auth/services/permission-seed-service";
import { NextlyError, describeError, immediateMessage } from "../../../errors";
import type {
  DynamicCollectionInsert,
  DynamicCollectionRecord,
  MigrationStatus,
  CollectionSource,
} from "../../../schemas/dynamic-collections/types";
import { assertGlobalResourceSlugAvailable } from "../../../services/lib/resource-slug-guard";
import type { Logger } from "../../../services/shared";
import { BaseRegistryService } from "../../../shared/base-registry-service";
import type {
  BaseListOptions,
  BaseListResult,
} from "../../../shared/base-registry-service";
import { canonicalJson } from "../../../shared/lib/canonical-json";
import { fieldDefaultsSignature } from "../../../shared/lib/field-defaults";
import { clearRegistryRowCache } from "../../dynamic-collections/services/collection-row-cache";
import { flushContentChange } from "../../flush-content-change";
import { stopReleasesHolding } from "../../releases/early-stop";
import { getActiveExtensionSchema } from "../../schema/extension/active-schema";
import { declarationTakesRow } from "../../schema/migrate/plugin/declared-owner";
import { settingsOf } from "../../schema/migrate-create/entity-settings";
import type { ExtensionSchemaRecord } from "../../schema/ownership/dependent-elements";
import { DEMOTED_FROM_CODE } from "../../schema/pipeline/demoted-from-code";
import { isHandedToBuilder } from "../../schema/pipeline/registered-collections";
import {
  calculateSchemaHash,
  schemaHashesMatch,
} from "../../schema/services/schema-hash";
import { assertNoNewSiblingClashes } from "../../schema/sibling-fields";
import {
  clearWebhookRecording,
  setWebhookRecording,
} from "../../webhooks/recording-policy";
import { isConfigOwnedSource } from "../../webhooks/recording-provenance";

import type { CollectionDbOptions } from "./collection-db-options";
import { resolveDescription } from "./collection-sync-service";

/** Options for updating a collection. */
export interface UpdateCollectionOptions {
  /** Source making the update. Used to enforce locking rules. */
  source?: CollectionSource;
  /**
   * Hands a collection the configuration defines to the Schema Builder: the one change a locked
   * row takes from a caller that is not the sync, and the one update that writes the row's
   * source, with its lock, in the same statement (`handsOverToBuilder`). It takes the app's own
   * row (`source: "code"`), and one that is the Builder's already and was locked again by a sync
   * of an earlier release. A plugin's row is refused as any other change to it is.
   */
  handOver?: "builder";
  /**
   * With `handOver`: the row is a plugin's by the plugin's legacy `collections` key, whose
   * collection a demote may hand over as the app's own. Set by the demote, which refuses a
   * collection a plugin contributes.
   */
  legacyPlugin?: true;
  /**
   * Gives the row to the declaration the code-first sync writes (`source`) where the row records
   * another owner the declaration takes it from (`declarationClaims`): its source, lock and
   * config path written together, as a hand-over writes them. Set by the code-first sync alone,
   * whose `source` is the declaration's origin.
   */
  claim?: true;
}

/**
 * Whether an update hands a collection to the Schema Builder: asked for, of a row the app's
 * configuration made or one that is the Builder's already. A plugin registers its collection
 * again at every start, so its row has nobody to be handed over by.
 */
function handsOverToBuilder(
  existing: Pick<DynamicCollectionRecord, "source">,
  options: UpdateCollectionOptions | undefined
): boolean {
  return (
    options?.handOver === "builder" &&
    (existing.source === "code" ||
      existing.source === "ui" ||
      (options.legacyPlugin === true && isPipelineSource(existing.source)))
  );
}

/**
 * Whether the configuration's declaration of a collection, by `declared` (`code` or
 * `plugin:<name>`), takes a row that records another owner. What the configuration declares owns
 * the row, at a start and a reload alike:
 * - a row code or a plugin owns takes the declaration's origin, so a plugin's collection an earlier
 *   reload recorded as the app's own (`code`) is recorded as the plugin's, and the other way round;
 * - a row a demote handed to the Schema Builder is taken by a plugin's declaration, which registers
 *   its collection at every start whoever holds the address; the app's own entry over it is
 *   ignored instead (`builderOwnsDeclared`);
 * - a row made in the Schema Builder, without the demote's mark, keeps its owner.
 */
function declarationClaims(
  declared: CollectionSource,
  existing: Pick<DynamicCollectionRecord, "source" | "configPath">
): boolean {
  return (
    declarationTakesRow(declared, existing) ||
    (isHandedToBuilder(existing) && declared.startsWith("plugin:"))
  );
}

/**
 * Whether a collection the app's configuration declares is one that was handed to the Schema
 * Builder: its row is the Builder's and carries the hand-over's mark, and the entry is the app's
 * own. The sync then writes nothing to the row, in a real run and in the plan of one alike. A
 * collection made in the Builder carries no such mark, and a code entry under its address is
 * applied to it as before; so is a plugin's entry, but one of its legacy `collections` key
 * (`yieldsToBuilder`) leaves a handed-over record as the app's own entry does.
 */
function builderOwnsDeclared(
  config: Pick<CodeFirstCollectionConfig, "source" | "yieldsToBuilder">,
  existing:
    | Pick<DynamicCollectionRecord, "source" | "configPath">
    | null
    | undefined
): boolean {
  // The pipeline's answer to "handed to the Builder", so the registry and every road that builds a
  // desired schema leave the same entries to the Builder.
  return (
    !!existing &&
    isHandedToBuilder(existing) &&
    ((config.source ?? "code") === "code" || config.yieldsToBuilder === true)
  );
}

/**
 * Whether the code-first sync's decision for `config` leaves the row unchanged although its owner
 * differs from the declaration's (`declarationClaims`): a write of its owner alone is owed.
 */
function ownerOnlyChange(
  config: Pick<CodeFirstCollectionConfig, "source">,
  decision: CodeFirstSyncStep
): boolean {
  return (
    decision.step === "unchanged" &&
    declarationClaims(config.source ?? "code", decision.existing)
  );
}

/** Input for registering a code-first collection during sync. */
/** The validation entry a refused `dbName` move carries, which the sync reports and never recovers from. */
const TABLE_RENAME_REFUSED = "TABLE_RENAME_REFUSED";

/**
 * The refusal of a code-first collection's move from table `from` to table `to`, naming both and
 * why. It is the collection's configuration that asks for the move, so the message is the
 * operator's to read in full.
 */
function tableRenameRefused(
  move: { slug: string; from: string; to: string },
  reason: string,
  cause?: unknown
): NextlyError {
  const message = `Collection '${move.slug}' cannot move from table '${move.from}' to '${move.to}': ${reason}. It keeps table '${move.from}'.`;
  return new NextlyError({
    code: "VALIDATION_ERROR",
    publicMessage: message,
    publicData: {
      errors: [{ path: "dbName", code: TABLE_RENAME_REFUSED, message }],
    },
    logContext: { reason: "table-rename-refused", ...move },
    cause: cause instanceof Error ? cause : undefined,
  });
}

/**
 * Whether a code-first sync's failure is a registration an earlier sync already made, which the
 * sync recovers from by reading the row back. Classified on the thrown error's own message: a
 * description concatenates the cause chain, so a genuine failure that merely wraps something
 * saying "already exists" would enter duplicate recovery and mask the real error. The structured
 * `DUPLICATE` code is preferred, with the message read for an error that bubbles up from a deeper
 * layer without one. A refused `dbName` move is never one: it is reported as it is.
 */
function isDuplicateRegistration(error: unknown): boolean {
  if (isTableRenameRefusal(error)) return false;
  if (NextlyError.is(error) && error.code === "DUPLICATE") return true;
  const immediate = immediateMessage(error).toLowerCase();
  return (
    immediate.includes("already exists") ||
    immediate.includes("duplicate") ||
    immediate.includes("unique constraint")
  );
}

/** Whether `error` is a refused `dbName` move (`tableRenameRefused`). */
function isTableRenameRefusal(error: unknown): boolean {
  if (!NextlyError.is(error)) return false;
  const errors = (
    error.publicData as { errors?: { code?: unknown }[] } | undefined
  )?.errors;
  return (
    Array.isArray(errors) &&
    errors.some(entry => entry?.code === TABLE_RENAME_REFUSED)
  );
}

export interface CodeFirstCollectionConfig {
  slug: string;
  labels: { singular: string; plural: string };
  fields: DynamicCollectionInsert["fields"];
  description?: string;
  tableName?: string;
  timestamps?: boolean;
  /** Whether the collection has the Draft/Published status feature enabled. */
  status?: boolean;
  /** Resolved content-versioning config (or null when unversioned). */
  versions?: DynamicCollectionInsert["versions"];
  /** Cache-revalidation config (or null when the collection sets none). */
  revalidate?: DynamicCollectionInsert["revalidate"];
  /** Webhook recording policy (or null when the collection records, the default). */
  webhooks?: DynamicCollectionInsert["webhooks"];
  /** Whether collection-level i18n is enabled (mirrors `status`). */
  localized?: boolean;
  admin?: DynamicCollectionInsert["admin"];
  configPath?: string;
  /**
   * Per-collection database options (id generator, client-supplied ids).
   * Not stored on the row and not published by the sync: the code config is
   * their only source, and each lifecycle publishes them from that config at
   * its own end. See `publishCollectionDbOptions`.
   */
  db?: CollectionDbOptions;
  /**
   * Provenance (D14): `"code"` for app code-first collections, `"plugin:<name>"`
   * for plugin-contributed ones. Defaults to `"code"` when omitted.
   */
  source?: CollectionSource;
  /**
   * Whether a record a demote handed to the Schema Builder stays the Builder's under a plugin's
   * declaration, as it does under the app's: a collection of the plugin's legacy `collections` key
   * (`PluginEntitySources.legacyCollections`), which a demote can hand over.
   */
  yieldsToBuilder?: true;
}

/**
 * The columns a collection's declaration gives a row it registers, before
 * where the row came from (source, lock, config path), which each caller
 * adds. One projection for the start's sync and `nextly migrate`'s writer.
 */
function declaredRegistration(
  config: CodeFirstCollectionConfig,
  schemaHash: string,
  tableName: string
): Omit<DynamicCollectionInsert, "source" | "locked" | "configPath"> {
  return {
    slug: config.slug,
    labels: config.labels,
    tableName,
    description: config.description,
    fields: config.fields,
    timestamps: config.timestamps ?? true,
    admin: config.admin,
    // Forward Draft/Published flag so code-first collections that
    // opt in actually write the column on first sync.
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
 * The columns a collection's declaration rewrites on a schema change: its
 * fields, the switches that change its tables, its table and its metadata.
 * Where the row came from is the caller's to add, or to leave.
 */
function declaredRow(
  config: CodeFirstCollectionConfig,
  schemaHash: string,
  tableName: string
): Partial<DynamicCollectionInsert> {
  return {
    ...declaredMetadata(config),
    fields: config.fields,
    // Resolved, as a registration resolves it: a config that drops
    // `timestamps: false` returns the collection to the default, which an
    // undefined value would leave unwritten.
    timestamps: config.timestamps ?? true,
    schemaHash,
    status: config.status === true,
    versions: config.versions,
    // Send explicit null (not undefined) when the config removed
    // `revalidate`, so updateCollection actually clears the column
    // instead of leaving the stale config persisted.
    revalidate: config.revalidate ?? null,
    // Send explicit null (not undefined) when the config removed
    // `webhooks`, so updateCollection actually clears the column
    // instead of leaving a stale opt-out suppressing the outbox.
    webhooks: config.webhooks ?? null,
    localized: config.localized === true,
    tableName,
  };
}

/** The columns a metadata-only change rewrites: labels, description and admin options. */
function declaredMetadata(
  config: CodeFirstCollectionConfig
): Partial<DynamicCollectionInsert> {
  return {
    labels: config.labels,
    // Resolved, because a collection may spell its description under `admin` — and
    // compared in `codeFirstSyncStep` for the same reason: without it, editing or removing
    // that spelling leaves the row stale until some unrelated schema change happens to
    // trigger a write.
    description: resolveDescription(config) ?? null,
    // Explicit null when the config no longer declares an admin block, so
    // `updateCollection` clears the column instead of reading `undefined` as "leave
    // unchanged" and stranding a sidebar position the config has dropped. Same
    // reasoning as `revalidate` and `webhooks` in `declaredRow`.
    admin: config.admin ?? null,
  };
}

/** How `nextly migrate`'s writer hands a recorded entity to its registry service. */
export interface RecordedWriteOptions<TRecord> {
  /**
   * The row as read before this write, `null` for none, so a caller that
   * reads the whole registry once asks for no row of its own. Absent, the
   * service reads it.
   */
  existing?: TRecord | null;
  /**
   * A Builder record leaves what it does not say: a description or admin
   * block it omits keeps the stored one, as the Builder's own registry upsert
   * does, rather than clearing it.
   */
  leavesUnsaid?: boolean;
  /**
   * Of the settings a Builder record leaves unsaid, those an applied
   * migration cleared: its record no longer says one an earlier record of
   * the entity said. These are cleared rather than kept, so a clearing made
   * in the Builder travels like any other settings change.
   */
  cleared?: ReadonlySet<UnsaidSetting>;
  /**
   * Answer what the write would do, writing nothing: `created` for a row the
   * registry lacks, `updated` for one that differs, `unchanged` for one that
   * matches. The read-only comparison of the registry with the newest applied
   * snapshot (`registry-consistency`) asks the writer itself, so a row it
   * reports as differing is exactly one `nextly migrate` would rewrite.
   */
  judgeOnly?: boolean;
}

/** A setting a Builder record may leave unsaid (`RecordedWriteOptions.leavesUnsaid`). */
export type UnsaidSetting = "description" | "admin";

/**
 * `config` with the description and admin block it does not say taken from
 * `existing`, so they are neither compared nor written (`leavesUnsaid`),
 * unless a migration cleared them (`cleared`). One rule for every kind's
 * recorded writer.
 */
export function withUnsaidKept<
  TConfig extends { description?: string; admin?: unknown },
>(
  config: TConfig,
  existing: { description?: string | null; admin?: unknown } | null,
  cleared: ReadonlySet<UnsaidSetting> = new Set()
): TConfig {
  if (existing === null) return config;
  return {
    ...config,
    ...(config.description === undefined &&
    !cleared.has("description") &&
    existing.description !== null &&
    existing.description !== undefined
      ? { description: existing.description }
      : {}),
    ...(config.admin === undefined && !cleared.has("admin") && existing.admin
      ? { admin: existing.admin }
      : {}),
  };
}

/**
 * Whether the settings of a declared field list differ from a stored one's
 * where the schema hash cannot see them: each field's admin options (help
 * text, placeholder, hidden and the rest), custom data, allowed components,
 * filter options and declared defaults, at any depth.
 * They change no column, so the hash leaves them out, yet the row carries
 * them and the admin reads them from it.
 *
 * Each side is read as a snapshot records it (`settingsOf`): functions and
 * what held only functions or nothing are left out, and an empty object is
 * no setting. A declaration, the row a start stored from it and the row
 * `nextly migrate` wrote from its snapshot then compare equal, so no writer
 * undoes another's row. One answer for every kind's code-first decision.
 */
export function fieldSettingsChanged(
  declared: unknown,
  stored: unknown
): boolean {
  return (
    canonicalJson(fieldSettingsOf(declared)) !==
    canonicalJson(fieldSettingsOf(stored))
  );
}

/** The settings `fieldSettingsChanged` compares, field by field, in order. */
function fieldSettingsOf(fields: unknown): unknown[] {
  if (!Array.isArray(fields)) return [];
  return fields.map((field: unknown) => {
    if (field === null || typeof field !== "object") return null;
    const {
      name,
      admin,
      custom,
      components,
      filterOptions,
      defaultValue,
      fields: nested,
      blocks,
    } = field as Record<string, unknown>;
    return {
      name: name ?? null,
      admin: recordedSetting(admin),
      custom: recordedSetting(custom),
      // Hash-excluded too, and stored with the field where they are data: a
      // component field's allowed components, a relationship's filter.
      components: recordedSetting(components),
      filterOptions: recordedSetting(filterOptions),
      // A declared default (a computed one is a function, left out): Singles
      // and field groups have no other comparison of it.
      defaultValue: recordedSetting(defaultValue),
      fields: fieldSettingsOf(nested),
      blocks: Array.isArray(blocks)
        ? blocks.map((block: unknown) => {
            const { slug, fields: inBlock } =
              block !== null && typeof block === "object"
                ? (block as Record<string, unknown>)
                : {};
            return { slug: slug ?? null, fields: fieldSettingsOf(inBlock) };
          })
        : [],
    };
  });
}

/** A setting as a snapshot records it, or null where it records none. */
function recordedSetting(value: unknown): unknown {
  const recorded = settingsOf({ value }, "code").value;
  if (recorded === undefined || recorded === null) return null;
  return typeof recorded === "object" &&
    !Array.isArray(recorded) &&
    Object.keys(recorded).length === 0
    ? null
    : recorded;
}

/** Result of syncing code-first collections. */
export interface SyncResult {
  created: string[];
  updated: string[];
  unchanged: string[];
  errors: Array<{ slug: string; error: string }>;
}

/**
 * Pipeline-managed sources (D14): app code-first (`code`) and plugin-contributed
 * (`plugin:<name>`). These are locked-by-default and may be updated by the boot
 * pipeline even when locked — unlike Builder (`ui`) entities, which are edited
 * through the admin and protected by the optimistic lock.
 */
function isPipelineSource(source: CollectionSource | undefined): boolean {
  return source === "code" || (!!source && source.startsWith("plugin:"));
}

/** `{ plugin }` where a plugin is named, nothing otherwise. */
function withPlugin(plugin: string | undefined): { plugin?: string } {
  return plugin === undefined ? {} : { plugin };
}

/** The plugin a registry row's `source` names (`plugin:<name>`), or none for any other source. */
function pluginOfSource(source: string | null | undefined): string | undefined {
  return source?.startsWith("plugin:") === true
    ? source.slice("plugin:".length)
    : undefined;
}

/**
 * What a code-first sync does with one collection (`codeFirstSyncStep`), with the record it acts
 * on when the registry holds one, the schema hash it records and the table it addresses.
 */
type CodeFirstSyncStep = { schemaHash: string; desiredTableName: string } & (
  | { step: "create" }
  | {
      step: "update" | "metadata" | "unchanged";
      existing: DynamicCollectionRecord;
    }
);

/** Options for listing collections. */
export interface ListCollectionsOptions extends BaseListOptions {
  source?: CollectionSource;
  migrationStatus?: MigrationStatus;
}

/**
 * Result of listing collections with pagination info.
 *
 * Declared as a `type` alias rather than an empty `interface` because the latter
 * triggers @typescript-eslint/no-empty-object-type. We intentionally keep this
 * named export so callers can import a domain-specific name even though it has
 * no extra members today.
 */
export type ListCollectionsResult = BaseListResult<DynamicCollectionRecord>;

export class CollectionRegistryService extends BaseRegistryService<
  DynamicCollectionRecord,
  MigrationStatus
> {
  protected readonly registryTableName = "dynamic_collections";
  protected readonly resourceType = "Collection";
  protected readonly tableNamePrefix = "dc_";

  private permissionSeedService?: PermissionSeedService;
  /** Invoked when code-first sync resolves a new `tableName` for an existing slug. */
  private onTableNameChanged?: (slug: string) => void;

  constructor(adapter: DrizzleAdapter, logger: Logger) {
    super(adapter, logger);
  }

  protected getSearchColumns(): string[] {
    return ["slug"];
  }

  /** Set the PermissionSeedService for auto-seeding permissions on collection sync. */
  setPermissionSeedService(service: PermissionSeedService): void {
    this.permissionSeedService = service;
  }

  /** Register a callback fired when sync resolves a new `tableName` for a slug. */
  setOnTableNameChanged(callback: (slug: string) => void): void {
    this.onTableNameChanged = callback;
  }

  async getCollectionBySlug(
    slug: string,
    // Optional transaction-bound executor so the lookup runs on the caller's
    // transaction connection instead of taking a second pooled one.
    executor?: unknown
  ): Promise<DynamicCollectionRecord | null> {
    return this.getRecordBySlug(slug, executor);
  }

  async getCollection(slug: string): Promise<DynamicCollectionRecord> {
    return this.getRecordOrThrow(slug);
  }

  /**
   * A collection's record, or null, from the registry row cache outside a transaction
   * (`getRecordBySlugForRead`): for a read that decides no write. A write decides from
   * `getCollectionBySlug`, which reads the row as stored.
   */
  // Reached only through the DI container, which the dead-code gate cannot trace.
  // fallow-ignore-next-line unused-class-member
  async getCollectionBySlugForRead(
    slug: string
  ): Promise<DynamicCollectionRecord | null> {
    return this.getRecordBySlugForRead(slug);
  }

  /**
   * Every collection's slug and labels, read without the rest of its record:
   * what a screen naming every collection needs.
   */
  async getAllLabels(
    options: { forWrite?: boolean } = {}
  ): Promise<Array<Pick<DynamicCollectionRecord, "slug" | "labels">>> {
    const records = await this.getAllRecordsWithColumns(["labels"], options);
    return records.map(({ slug, labels }) => ({ slug, labels }));
  }

  /**
   * Every collection's slug and `revalidate` setting, read without the rest of its record: what a
   * change that busts every collection's cached reads at once needs.
   */
  // Reached only through the DI container, which the dead-code gate cannot trace.
  // fallow-ignore-next-line unused-class-member
  async getAllRevalidateConfigs(): Promise<
    Array<Pick<DynamicCollectionRecord, "slug" | "revalidate">>
  > {
    const records = await this.getAllRecordsWithColumns(["revalidate"]);
    return records.map(({ slug, revalidate }) => ({ slug, revalidate }));
  }

  /**
   * The slugs of every collection with a Draft/Published lifecycle, read
   * without the rest of their records: what a decision about publishing
   * across collections needs.
   */
  // Reached only through the DI container, which the dead-code gate cannot trace.
  // fallow-ignore-next-line unused-class-member
  async getSlugsWithStatus(): Promise<Set<string>> {
    const records = await this.getAllRecordsWithColumns(["status"]);
    return new Set(
      records.filter(({ status }) => status === true).map(({ slug }) => slug)
    );
  }

  async getAllCollections(
    options?: ListCollectionsOptions
  ): Promise<DynamicCollectionRecord[]> {
    return this.getAllRecords(options);
  }

  /**
   * Every collection, oldest first, from the registry cache outside a
   * transaction (`getAllRecordsForRead`): for a read that decides no write,
   * such as a screen or a widget listing the collections. A write decides
   * from `getAllCollections`, which reads them as stored.
   */
  // Reached only through the DI container, which the dead-code gate cannot trace.
  // fallow-ignore-next-line unused-class-member
  async getAllCollectionsForRead(): Promise<DynamicCollectionRecord[]> {
    return this.getAllRecordsForRead();
  }

  /**
   * Find pipeline-managed collections (code/plugin) that are no longer in the
   * current config — orphans left after a plugin or code collection was removed
   * (D14). They are RETAINED (never auto-dropped); `nextly prune` drops them
   * explicitly. Builder (`ui`) collections are excluded — they are managed via
   * the Visual Schema Builder, not the code config.
   */
  async findOrphanedCollections(
    currentSlugs: string[]
  ): Promise<DynamicCollectionRecord[]> {
    const current = new Set(currentSlugs);
    const all = await this.getAllCollections();
    return all.filter(r => isPipelineSource(r.source) && !current.has(r.slug));
  }

  async listCollections(
    options?: ListCollectionsOptions
  ): Promise<ListCollectionsResult> {
    return this.listRecords(options);
  }

  async isLocked(slug: string): Promise<boolean> {
    return this.checkIsLocked(slug);
  }

  async updateMigrationStatus(
    slug: string,
    status: MigrationStatus,
    migrationId?: string
  ): Promise<void> {
    await this.updateRecordMigrationStatus(slug, status, migrationId);
    // Every write to a collection's registry row clears the cached rows, so
    // this process never serves the row as it was (`collection-row-cache`).
    clearRegistryRowCache();
  }

  async updateMigrationStatusWithVerification(
    slug: string,
    tableName: string
  ): Promise<{ verified: boolean; status: MigrationStatus }> {
    const result = await this.updateMigrationStatusWithTableVerification(
      slug,
      tableName
    );
    clearRegistryRowCache();
    return result;
  }

  async getPendingMigrations(): Promise<DynamicCollectionRecord[]> {
    return this.getRecordsWithPendingMigrations();
  }

  /**
   * What `registerCollection` refuses before it writes: a slug another resource holds, or one this
   * registry already has. Reads only, so a dry run asks the registration's own question.
   */
  async assertRegistrable(slug: string): Promise<void> {
    await assertGlobalResourceSlugAvailable(this.adapter, slug);

    const existing = await this.getCollectionBySlug(slug);
    if (existing) {
      // Generic "Resource already exists." from the factory; the slug moves
      // to logContext (operator only, never wire-bound) per §13.8.
      throw NextlyError.duplicate({
        logContext: { reason: "collection-slug-conflict", slug },
      });
    }
  }

  /**
   * What `updateCollection` refuses before it writes, answering the record it would update: a
   * missing record, a new pair of sibling fields, a slug another resource holds, or a record
   * defined in code changed from anywhere but the sync. Reads only, so a dry run asks the update's
   * own question.
   */
  async assertUpdatable(
    slug: string,
    data: Partial<DynamicCollectionInsert>,
    options?: UpdateCollectionOptions
  ): Promise<DynamicCollectionRecord> {
    const existing = await this.getCollection(slug);
    // Every road that rewrites a collection's registry row reaches this write, the schema
    // endpoint's among them, so the sibling rule is asked here too, before the row changes: only a
    // pair of sibling fields this update creates is refused, and one already held keeps working.
    if (data.fields !== undefined) {
      assertNoNewSiblingClashes(
        { kind: "collection", slug },
        data.fields,
        existing.fields ?? [],
        // The configuration's and plugins' sync writes `define*` output, with its added
        // system fields; every other caller writes fields as it was sent.
        // A hand-over writes the fields the configuration defined too.
        isPipelineSource(options?.source) ||
          handsOverToBuilder(existing, options)
          ? { definedInCode: "collection" }
          : {}
      );
    }

    const targetSlug = data.slug ?? slug;
    await assertGlobalResourceSlugAvailable(this.adapter, targetSlug, {
      currentResourceType: "collection",
      currentResourceId: existing.id,
    });

    if (
      existing.locked &&
      !isPipelineSource(options?.source) &&
      !handsOverToBuilder(existing, options)
    ) {
      // Defined in code: the caller is told so, which is a fact about the
      // thing and not about their permissions; slug and source go to the log.
      throw NextlyError.definedInCode({
        thing: "collection",
        change: "change",
        logContext: {
          reason: "collection-locked",
          slug,
          source: options?.source,
        },
      });
    }
    return existing;
  }

  /**
   * What `deleteCollection` refuses before it deletes, answering the record it would delete: a
   * missing record, or one defined in code without `force`. Reads only, so a dry run asks the
   * deletion's own question.
   */
  async assertDeletable(
    slug: string,
    options?: { force?: boolean }
  ): Promise<DynamicCollectionRecord> {
    const existing = await this.getCollection(slug);

    if (existing.locked && !options?.force) {
      // Defined in code, as the caller is told; the slug goes to the log.
      // `force` is the explicit, authorized drop path (e.g. `nextly prune`).
      throw NextlyError.definedInCode({
        thing: "collection",
        change: "delete",
        logContext: { reason: "collection-locked-delete", slug },
      });
    }
    return existing;
  }

  async registerCollection(
    data: DynamicCollectionInsert,
    /**
     * `seedPermissions: false` leaves the collection's permissions to a seeding
     * the caller knows follows, as a start's does (`syncCodeFirstCollections`).
     */
    options: { seedPermissions?: boolean } = {}
  ): Promise<DynamicCollectionRecord> {
    this.logger.debug("Registering collection", { slug: data.slug });

    await this.assertRegistrable(data.slug);

    const now = this.formatDateForDb();
    const tableName = this.ensureTableNamePrefix(data.tableName);
    const fieldsJson = JSON.stringify(data.fields);
    const schemaHash = data.schemaHash ?? this.computeSimpleHash(fieldsJson);

    const record: Record<string, unknown> = {
      id: this.generateId(),
      slug: data.slug,
      labels: JSON.stringify(data.labels),
      table_name: tableName,
      description: data.description ?? undefined,
      fields: fieldsJson,
      timestamps: (data.timestamps ?? true) ? 1 : 0,
      admin: data.admin ? JSON.stringify(data.admin) : null,
      source: data.source,
      locked: (data.locked ?? isPipelineSource(data.source)) ? 1 : 0,
      // Persist Draft/Published flag. Stored as 0/1 to match how
      // `timestamps` and `locked` are written in this code path; the
      // SQLite/postgres/mysql Drizzle column types accept either form.
      status: data.status === true ? 1 : 0,
      // Persist the resolved versioning config as JSON (or null), the same way
      // `admin`/`hooks` are written on this raw-insert path.
      versions: data.versions ? JSON.stringify(data.versions) : null,
      // Persist the cache-revalidation config as JSON (or null), like `versions`.
      revalidate: data.revalidate ? JSON.stringify(data.revalidate) : null,
      // Persist the webhook recording policy as JSON (or null), like `revalidate`.
      webhooks: data.webhooks ? JSON.stringify(data.webhooks) : null,
      localized: data.localized === true ? 1 : 0,
      config_path: data.configPath,
      schema_hash: schemaHash,
      schema_version: data.schemaVersion ?? 1,
      migration_status: data.migrationStatus ?? "pending",
      last_migration_id: data.lastMigrationId,
      created_by: data.createdBy,
      hooks: data.hooks ? JSON.stringify(data.hooks) : null,
      created_at: now,
      updated_at: now,
    };

    try {
      // With the stored schema version's count (`writeRegistry`).
      const result = await this.writeRegistry(() =>
        this.adapter.insert<DynamicCollectionRecord>(
          this.registryTableName,
          record,
          { returning: "*" }
        )
      );
      clearRegistryRowCache();

      // Publish the decision into the live policy as well as the column. The
      // boot-time read only runs at startup, so without this a Builder-created
      // collection would keep recording until the next restart — the window in
      // which its content is most likely to be created. Code-first entities are
      // skipped: their config is the source of truth and is already published.
      if (!isConfigOwnedSource(data.source)) {
        setWebhookRecording(
          "collection",
          data.slug,
          data.webhooks?.record !== false,
          "db"
        );
      }

      this.logger.info("Collection registered", {
        slug: data.slug,
        source: data.source,
      });

      const deserializedRecord = this.deserializeRecord(result);

      if (
        this.permissionSeedService &&
        data.slug &&
        options.seedPermissions !== false
      ) {
        try {
          const permResult =
            await this.permissionSeedService.seedCollectionPermissions(
              data.slug
            );
          if (permResult.newPermissionIds?.length > 0) {
            await this.permissionSeedService.assignNewPermissionsToSuperAdmin(
              permResult.newPermissionIds
            );
          }
          this.logger.info("Collection permissions seeded", {
            slug: data.slug,
            created: permResult.created,
            total: permResult.total,
          });
        } catch (permError) {
          this.logger.error("Failed to seed collection permissions", {
            slug: data.slug,
            error: String(permError),
          });
        }
      }

      return deserializedRecord;
    } catch (error) {
      // Re-throw NextlyErrors unchanged (e.g. our duplicate throw above).
      // Map raw DB errors via fromDatabaseError; generic public message,
      // rich logContext. Normalise raw driver errors via toDbError(dialect)
      // first so unique/fk/etc. produce the right kind.
      if (NextlyError.is(error)) throw error;
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, error));
    }
  }

  async updateCollection(
    slug: string,
    data: Partial<DynamicCollectionInsert>,
    options?: UpdateCollectionOptions
  ): Promise<DynamicCollectionRecord> {
    this.logger.debug("Updating collection", { slug });

    const existing = await this.assertUpdatable(slug, data, options);

    const updateData: Record<string, unknown> = {
      updated_at: this.formatDateForDb(),
    };

    // Whether this update changes what the collection's documents are judged
    // against: its fields (by hash), or its draft/published or localization
    // switch. Asked of the update itself, so a pure-metadata sync that
    // re-sends unchanged fields is not one.
    const statusToggled =
      data.status !== undefined &&
      (data.status === true) !== (existing.status === true);
    const localizedToggled =
      data.localized !== undefined &&
      (data.localized === true) !== (existing.localized === true);
    const schemaChanged =
      statusToggled ||
      localizedToggled ||
      (data.fields !== undefined &&
        (data.schemaHash === undefined ||
          !schemaHashesMatch(data.schemaHash, existing.schemaHash)));

    if (data.labels) {
      updateData.labels = JSON.stringify(data.labels);
    }
    if (data.description !== undefined) {
      updateData.description = data.description;
    }
    if (data.fields) {
      updateData.fields = JSON.stringify(data.fields);
      // Bump schema_version + re-flag pending migration only on a PHYSICAL
      // schema change: fields (by hash), or a status / localized toggle (which
      // add/remove the status column or the companion localization schema). A
      // pure-metadata sync (versions/labels/admin) re-sends unchanged fields and
      // must not force a spurious pending-migration cycle. Without a hash we
      // cannot compare fields, so fall back to the prior always-bump behavior.
      if (schemaChanged) {
        updateData.schema_version = existing.schemaVersion + 1;
        updateData.migration_status = "pending";
      }
    }
    if (data.timestamps !== undefined) {
      updateData.timestamps = data.timestamps;
    }
    if (data.admin !== undefined) {
      updateData.admin = data.admin ? JSON.stringify(data.admin) : null;
    }
    if (data.schemaHash) {
      updateData.schema_hash = data.schemaHash;
    }
    if (data.locked !== undefined) {
      updateData.locked = data.locked;
    }
    // The one update that moves a row between owners: source and lock written together, so the
    // row is never the Builder's and locked, nor unlocked and still the configuration's, which
    // `findOrphanedCollections` would list once its code entry is gone.
    if (handsOverToBuilder(existing, options)) {
      updateData.source = "ui";
      updateData.locked = false;
      // Marked as handed over, whatever path the caller sent: what a later sync knows it by.
      updateData.config_path = DEMOTED_FROM_CODE;
    } else if (
      options?.claim === true &&
      options.source !== undefined &&
      isPipelineSource(options.source) &&
      declarationClaims(options.source, existing)
    ) {
      // The other move between owners: the declaration takes the row (`declarationClaims`). Its
      // source and lock together, and its config path, so a handed-over row loses the demote's mark
      // and is not taken for the Builder's again.
      updateData.source = options.source;
      updateData.locked = true;
      updateData.config_path = data.configPath ?? null;
    } else if (data.configPath !== undefined) {
      updateData.config_path = data.configPath;
    }
    if (data.hooks !== undefined) {
      updateData.hooks = data.hooks ? JSON.stringify(data.hooks) : null;
    }
    // Status toggle: when explicitly defined, write the new value; when
    // undefined, leave the column unchanged. Stored as 0/1 to match how
    // `timestamps` and `locked` are written elsewhere in this service.
    if (data.status !== undefined) {
      updateData.status = data.status === true ? 1 : 0;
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
    if (data.localized !== undefined) {
      updateData.localized = data.localized === true ? 1 : 0;
    }
    // Writeable so code-first sync can reconcile a changed `dbName`.
    if (data.tableName !== undefined) {
      updateData.table_name = this.ensureTableNamePrefix(data.tableName);
    }

    try {
      // With the stored schema version's count (`updateRowBySlug`).
      const results = await this.updateRowBySlug<DynamicCollectionRecord>(
        this.registryTableName,
        slug,
        updateData
      );

      if (results.length === 0) {
        // Generic "Not found." from the factory; slug moves to logContext.
        throw NextlyError.notFound({ logContext: { slug } });
      }

      // Mirror the stored change into the live policy so turning the switch
      // off takes effect on the next write, not the next restart. Keyed on the
      // slug the row is actually stored under: this method validates a
      // `data.slug` rename but never writes it, so keying on the requested new
      // slug would publish under a name nothing reads and clear the only entry
      // that matters.
      if (
        data.webhooks !== undefined &&
        !isConfigOwnedSource(options?.source)
      ) {
        setWebhookRecording(
          "collection",
          slug,
          data.webhooks?.record !== false,
          "db"
        );
      }

      this.logger.info("Collection updated", { slug });

      // A stricter schema (a required field added, a rule tightened, the
      // lifecycle switched off) can leave a scheduled release holding this
      // collection's documents with a hard problem: they are checked again
      // once this is durable, and such a release stops now rather than at
      // its instant.
      if (schemaChanged) await this.recheckReleasesHolding(slug);

      return this.deserializeRecord(results[0]);
    } catch (error) {
      if (NextlyError.is(error)) {
        throw error;
      }
      // Normalise raw driver errors so unique/fk/etc. produce the right kind.
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, error));
    }
  }

  /**
   * Hand the scheduled releases holding this collection's documents to the
   * early stop, once the change is durable.
   */
  private recheckReleasesHolding(slug: string): Promise<void> {
    return this.afterCommit(() =>
      stopReleasesHolding({
        scopes: [{ scopeKind: "collection", scopeSlug: slug }],
      })
    );
  }

  /**
   * Refuse, before anything is removed, to delete collections something
   * outside the set still depends on: a field that points at one, a foreign
   * key a plugin or the app declares on one of their tables, or another
   * owner's column, index, foreign key or check on one of them. Also refused
   * when any of those cannot be read (`collection-dependents`).
   *
   * Separate from {@link deleteCollection}, which removes only the registry
   * row: promotion hands a collection's table and slug to its code-first
   * definition, so whatever points at it still points at a collection there.
   * Every path that goes on to drop the table asks this first.
   *
   * @param slugs the collections deleted in one operation
   * @param options where the extension schema comes from; the one this
   *   process published unless a command compiled its own
   */
  async assertNothingDependsOn(
    slugs: readonly string[],
    options: {
      extensionSchema?: () => Promise<ExtensionSchemaRecord | null>;
    } = {}
  ): Promise<void> {
    // Loaded when a delete asks, not with the registry: every caller of the
    // registry would otherwise load the dependents readers it never uses.
    const [
      { assertNothingDependsOn, databaseDependentsSources },
      { collectionOwnTables },
    ] = await Promise.all([
      import("./collection-dependents"),
      import("../../schema/services/field-column-descriptor"),
    ]);
    const collections = [];
    for (const slug of slugs) {
      const record = await this.getCollection(slug);
      collections.push({
        slug,
        tables: collectionOwnTables(record.tableName, record.fields ?? []),
        // A plugin's collection: what the same plugin added to its tables goes with it.
        ...withPlugin(pluginOfSource(record.source)),
      });
    }
    await assertNothingDependsOn(
      collections,
      databaseDependentsSources(
        this.adapter,
        options.extensionSchema ??
          (() => Promise.resolve(getActiveExtensionSchema(this.dialect)))
      )
    );
  }

  async deleteCollection(
    slug: string,
    options?: { force?: boolean }
  ): Promise<void> {
    this.logger.debug("Deleting collection", { slug });

    await this.assertDeletable(slug, options);

    try {
      // Recovery points and version pins go with the collection, in the SAME
      // transaction as the registry row. Ordering alone cannot get this right:
      // sweeping first and then failing to delete destroys unsaved work
      // belonging to a collection that still exists, while sweeping afterwards can
      // leave rows nothing else collects. Atomicity avoids both, and it is
      // available here because this service talks to the adapter directly.
      //
      // Swept HERE rather than in the metadata service because this is the
      // method every deletion path reaches: the schema route, `db-sync-promote`
      // and `prune` all call it directly, so a sweep one level up would cover
      // one caller and miss three.
      //
      // What is swept, and what is deliberately kept, is for
      // `deleteEntityRegistryRow` to say.
      // The row, its sweep and the stored schema version's count in one
      // transaction (`deleteEntityRow`).
      const { deleted: count, expire } = await this.deleteEntityRow(
        "collection",
        slug
      );

      if (count === 0) {
        throw NextlyError.notFound({ logContext: { slug } });
      }

      // Drop the in-process recording decision with the row: a later
      // collection created under this slug must start from the recording
      // default rather than inherit a suppression whose row no longer exists.
      clearWebhookRecording("collection", slug);

      this.logger.info("Collection deleted", { slug });

      // Its documents are gone with it, so a scheduled release holding one
      // cannot run: stopped now rather than at its instant.
      await this.recheckReleasesHolding(slug);

      // Every cached read of it now describes rows that are gone: expired
      // here, the method every deletion path reaches, with the setting the
      // deleted row held. A delete that removed no row has thrown above.
      // Once the delete is durable: inside an enclosing transaction (a
      // plugin's `ctx.db.transaction` on SQLite) only when that commits, and
      // never for one that rolls back.
      await this.afterCommit(() =>
        flushContentChange(expire, this.logger, "a collection was deleted")
      );
    } catch (error) {
      if (NextlyError.is(error)) {
        throw error;
      }
      // Normalise raw driver errors so fk/etc. produce the right kind.
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, error));
    }
  }

  /**
   * The record the registry holds for a slug, from one read of every record
   * rather than a read per slug, so a sync costs the same number of reads for
   * five collections as for fifty. Where that read fails (a registry a
   * migration has not created yet), each slug is read on its own, as before, so
   * each failure lands on the collection it belongs to.
   */
  private async recordsBySlug(): Promise<
    (slug: string) => Promise<DynamicCollectionRecord | null>
  > {
    try {
      const records = new Map(
        (await this.getAllCollections()).map(record => [record.slug, record])
      );
      return slug => Promise.resolve(records.get(slug) ?? null);
    } catch {
      return slug => this.getCollectionBySlug(slug);
    }
  }

  /**
   * What a code-first sync does with `config`, given the record the registry holds for its slug
   * (null for none): register it (`create`), write a schema change through (`update`: fields, the
   * status switch, a declared default or the physical table changed), write only its metadata
   * (`metadata`: admin options, labels or description changed), or leave it (`unchanged`).
   *
   * The one decision of it: `syncCodeFirstCollections` acts on it, and
   * `planCodeFirstCollections` reports it without writing.
   */
  private codeFirstSyncStep(
    config: CodeFirstCollectionConfig,
    existing: DynamicCollectionRecord | null
  ): CodeFirstSyncStep {
    const schemaHash = calculateSchemaHash(config.fields);
    const desiredTableName = config.tableName
      ? this.ensureTableNamePrefix(config.tableName)
      : this.generateTableName(config.slug);
    if (!existing) return { step: "create", schemaHash, desiredTableName };
    const decided = (
      step: "update" | "metadata" | "unchanged"
    ): CodeFirstSyncStep => ({ step, existing, schemaHash, desiredTableName });
    if (
      this.schemaSyncNeeded(
        config,
        existing,
        !schemaHashesMatch(schemaHash, existing.schemaHash)
      ) ||
      // Declared defaults are read from the stored definitions when an
      // entry is created, and the schema hash omits them, so they need
      // their own comparison or a changed default never reaches the write.
      fieldDefaultsSignature(config.fields) !==
        fieldDefaultsSignature(existing.fields) ||
      // Field settings the hash omits (help text, placeholder, hidden): the
      // stored field list carries them, so a change to one alone rewrites it.
      fieldSettingsChanged(config.fields, existing.fields) ||
      // A collection's physical table: a changed `dbName` moves it.
      desiredTableName !== existing.tableName ||
      // The timestamp columns, which the schema hash omits: turning them on
      // or off changes the table, so the row must follow. The stored flag
      // may read back as 0/1, so it is compared as a boolean.
      (config.timestamps ?? true) !==
        (existing.timestamps == null ? true : Boolean(existing.timestamps))
    ) {
      return decided("update");
    }
    if (
      this.adminConfigChanged(config.admin, existing.admin) ||
      this.labelsChanged(config.labels, existing.labels) ||
      resolveDescription(config) !== (existing.description ?? undefined)
    ) {
      return decided("metadata");
    }
    return decided("unchanged");
  }

  /**
   * Which of `configs` a code-first sync would register (`created`) and which it would write
   * (`updated`), as `syncCodeFirstCollections` reports them, reading the registry and writing
   * nothing. `registryPresent: false` answers for a registry the sync is about to create, which
   * holds no record: every collection is created.
   */
  async planCodeFirstCollections(
    configs: CodeFirstCollectionConfig[],
    { registryPresent = true }: { registryPresent?: boolean } = {}
  ): Promise<Pick<SyncResult, "created" | "updated" | "unchanged">> {
    const planned: Pick<SyncResult, "created" | "updated" | "unchanged"> = {
      created: [],
      updated: [],
      unchanged: [],
    };
    for (const config of configs) {
      const existing = registryPresent
        ? await this.getCollectionBySlug(config.slug)
        : null;
      // The Schema Builder's collection is left as it is, as the sync leaves it.
      if (builderOwnsDeclared(config, existing)) {
        planned.unchanged.push(config.slug);
        continue;
      }
      const decision = this.codeFirstSyncStep(config, existing);
      // As the sync writes it: a row whose owner alone differs is written (`ownerOnlyChange`).
      const step = ownerOnlyChange(config, decision)
        ? "metadata"
        : decision.step;
      if (step === "create") planned.created.push(config.slug);
      else if (step === "unchanged") planned.unchanged.push(config.slug);
      else planned.updated.push(config.slug);
    }
    return planned;
  }

  /**
   * Brings the registry row of a collection the registry source records to
   * that record, as `nextly migrate` does after its migrations apply, and
   * writes nothing where the row already matches. The decision is the
   * code-first sync's (`codeFirstSyncStep`) and the columns are the ones it
   * writes (`declaredRow`), so migrate and a start agree on what matching
   * means.
   *
   * Unlike the sync it changes only what the declaration says: never where
   * the row came from (its source, lock or config path), never a physical
   * table (the migrations moved it), and no permission, which is another
   * writer's. `origin` is used only for a row it creates.
   */
  async writeRecordedCollection(
    recorded: CodeFirstCollectionConfig,
    {
      yieldsToBuilder,
      ...origin
    }: {
      source: CollectionSource;
      locked: boolean;
      yieldsToBuilder?: true;
    },
    options: RecordedWriteOptions<DynamicCollectionRecord> = {}
  ): Promise<"created" | "updated" | "unchanged"> {
    const existing =
      options.existing === undefined
        ? await this.getCollectionBySlug(recorded.slug)
        : options.existing;
    // The Schema Builder's collection, still declared in code: its row is the Builder's to change,
    // as the code-first sync leaves it, so a recorded declaration is not written over it. A judged
    // write only answers, as the sync's plan does, and says nothing.
    if (
      builderOwnsDeclared({ source: origin.source, yieldsToBuilder }, existing)
    ) {
      if (options.judgeOnly !== true)
        this.warnStillDeclaredInCode(recorded.slug);
      return "unchanged";
    }
    const config =
      options.leavesUnsaid === true
        ? withUnsaidKept(recorded, existing, options.cleared)
        : recorded;
    const decision = this.codeFirstSyncStep(config, existing);
    const { schemaHash, desiredTableName } = decision;
    if (decision.step === "unchanged") return "unchanged";
    // Judged, not written (`RecordedWriteOptions.judgeOnly`).
    if (options.judgeOnly === true) {
      return decision.step === "create" ? "created" : "updated";
    }
    if (decision.step === "create") {
      await this.registerCollection({
        ...declaredRegistration(config, schemaHash, desiredTableName),
        ...origin,
      });
      return "created";
    }
    await this.updateCollection(
      config.slug,
      decision.step === "update"
        ? declaredRow(config, schemaHash, desiredTableName)
        : declaredMetadata(config),
      // The row's own source, so a row defined in code is written as the
      // pipeline writes it, and its source is left as it is.
      { source: decision.existing.source }
    );
    return "updated";
  }

  /** The addresses already named as the Schema Builder's and still declared in code. */
  private readonly warnedStillInCode = new Set<string>();

  /**
   * Says, once for each address in this process, that a collection the Schema Builder owns is
   * still declared in the configuration. The sync and `nextly migrate` leave its registry record
   * to the Builder, and the roads that apply schema build its table from that record
   * (`withoutHandedToBuilder`), so the entry is ignored there; this names it, so it is removed.
   */
  private warnStillDeclaredInCode(slug: string): void {
    if (this.warnedStillInCode.has(slug)) return;
    this.warnedStillInCode.add(slug);
    this.logger.warn(
      `Collection "${slug}" belongs to the Schema Builder and is still declared in nextly.config. Its registry record and its table follow the Schema Builder, and the configuration's entry is ignored for both: remove it from the configuration's collections.`,
      { slug }
    );
  }

  async syncCodeFirstCollections(
    configs: CodeFirstCollectionConfig[],
    /**
     * `seedPermissions: false` when a seeding of every entity's permissions
     * follows, as at a start: the sync then leaves them to it, so each is
     * ensured once. Every other caller has its collections' permissions seeded
     * here, as before.
     */
    options: { seedPermissions?: boolean } = {}
  ): Promise<SyncResult> {
    this.logger.info("Syncing code-first collections", {
      count: configs.length,
    });
    const seedPermissions = options.seedPermissions !== false;
    // This collection's permissions, or nothing where a later seeding is left to.
    const seedFor = (slug: string): Promise<void> =>
      seedPermissions
        ? this.seedPermissionsForCollection(slug)
        : Promise.resolve();
    const recordOf = await this.recordsBySlug();

    const result: SyncResult = {
      created: [],
      updated: [],
      unchanged: [],
      errors: [],
    };

    for (const config of configs) {
      try {
        const held = await recordOf(config.slug);
        if (builderOwnsDeclared(config, held)) {
          // The Schema Builder's collection, still declared in code: its row is the Builder's to
          // change, so the sync writes nothing to it, and says which entry to remove.
          this.warnStillDeclaredInCode(config.slug);
          await seedFor(config.slug);
          result.unchanged.push(config.slug);
          continue;
        }
        const decision = this.codeFirstSyncStep(config, held);
        const { schemaHash, desiredTableName } = decision;
        // A row whose only difference is its owner is written too, its owner alone
        // (`declarationClaims`): the field-level comparison never asks who owns the row.
        const step = ownerOnlyChange(config, decision)
          ? "metadata"
          : decision.step;

        if (decision.step === "create") {
          await this.registerCollection(
            {
              ...declaredRegistration(config, schemaHash, desiredTableName),
              source: config.source ?? "code",
              locked: true,
              configPath: config.configPath,
            },
            // Registering seeds the collection's permissions, unless a later
            // seeding of every entity's is left to.
            { seedPermissions }
          );
          result.created.push(config.slug);
        } else if (decision.step === "update") {
          const { existing } = decision;
          // Fields changed, status toggle flipped, or `dbName` resolved to a
          // new physical table — all three need to be written through.
          if (desiredTableName !== existing.tableName) {
            await this.renamePhysicalTable(
              existing.tableName,
              desiredTableName,
              config.slug
            );
            this.onTableNameChanged?.(config.slug);
          }
          await this.updateCollection(
            config.slug,
            {
              ...declaredRow(config, schemaHash, desiredTableName),
              configPath: config.configPath,
              locked: true,
            },
            { source: config.source ?? "code", claim: true }
          );
          result.updated.push(config.slug);
          await seedFor(config.slug);
        } else if (step === "metadata") {
          await this.updateCollection(
            config.slug,
            {
              ...declaredMetadata(config),
              configPath: config.configPath,
              locked: true,
            },
            { source: config.source ?? "code", claim: true }
          );
          result.updated.push(config.slug);
        } else {
          await seedFor(config.slug);
          result.unchanged.push(config.slug);
        }
      } catch (error) {
        // For NextlyError, the public `message` is a generic string like
        // "An unexpected error occurred." that hides the actual SQL or
        // constraint failure. Pull the structured details (cause +
        // logContext) so the recorded `error` field surfaces enough
        // signal for a contributor to fix the issue without rerunning
        // with a debugger. Fall back to plain `error.message` for
        // non-NextlyError throws.
        const message = describeError(error);
        // Whether the row is one an earlier sync made (`isDuplicateRegistration`).
        const isDuplicate = isDuplicateRegistration(error);
        if (isDuplicate) {
          const refetched = await this.getCollectionBySlug(config.slug).catch(
            () => null
          );
          if (refetched) {
            this.logger.warn(
              `Code-first sync: "${config.slug}" already in DB — treating as unchanged`,
              { slug: config.slug }
            );
            result.unchanged.push(config.slug);
          } else {
            const disambiguatedTableName = `dc_${config.slug.replace(/-/g, "_")}_cf`;
            try {
              const retrySchemaHash = calculateSchemaHash(config.fields);
              await this.registerCollection({
                slug: config.slug,
                labels: config.labels,
                tableName: disambiguatedTableName,
                description: config.description,
                fields: config.fields,
                timestamps: config.timestamps ?? true,
                admin: config.admin,
                source: config.source ?? "code",
                locked: true,
                status: config.status === true,
                // Forward the i18n flag on the table_name-conflict recovery path
                // too (parity with the primary register + update branches), so a
                // collection recovered here does not silently lose localization.
                localized: config.localized === true,
                versions: config.versions,
                revalidate: config.revalidate,
                webhooks: config.webhooks,
                configPath: config.configPath,
                schemaHash: retrySchemaHash,
              });
              this.logger.warn(
                `Code-first sync: "${config.slug}" had table_name conflict — registered with table "${disambiguatedTableName}"`,
                { slug: config.slug, tableName: disambiguatedTableName }
              );
              result.created.push(config.slug);
            } catch (retryError) {
              const retryMessage = describeError(retryError);
              result.errors.push({
                slug: config.slug,
                error: `table_name conflict (tried "${disambiguatedTableName}"): ${retryMessage}`,
              });
            }
          }
        } else {
          result.errors.push({ slug: config.slug, error: message });
        }
      }
    }

    this.logger.info("Code-first sync completed", {
      created: result.created.length,
      updated: result.updated.length,
      unchanged: result.unchanged.length,
      errors: result.errors.length,
    });

    return result;
  }

  async registerCollectionInTransaction(
    tx: TransactionContext,
    data: DynamicCollectionInsert
  ): Promise<DynamicCollectionRecord> {
    await assertGlobalResourceSlugAvailable(this.adapter, data.slug);

    const existing = await tx.selectOne<DynamicCollectionRecord>(
      this.registryTableName,
      {
        where: this.whereEq("slug", data.slug),
      }
    );

    if (existing) {
      // Generic duplicate message; slug moves to logContext per §13.8.
      throw NextlyError.duplicate({
        logContext: {
          reason: "collection-slug-conflict-tx",
          slug: data.slug,
        },
      });
    }

    const now = this.formatDateForDb();
    const record: Record<string, unknown> = {
      id: this.generateId(),
      slug: data.slug,
      labels: JSON.stringify(data.labels),
      table_name: data.tableName,
      description: data.description,
      fields: JSON.stringify(data.fields),
      timestamps: (data.timestamps ?? true) ? 1 : 0,
      admin: data.admin ? JSON.stringify(data.admin) : null,
      source: data.source,
      locked: (data.locked ?? isPipelineSource(data.source)) ? 1 : 0,
      // Same as registerCollection — persist Draft/Published as 0/1.
      status: data.status === true ? 1 : 0,
      // Same as registerCollection — persist the resolved versioning config.
      versions: data.versions ? JSON.stringify(data.versions) : null,
      // Same as registerCollection — persist the cache-revalidation config.
      revalidate: data.revalidate ? JSON.stringify(data.revalidate) : null,
      // Same as registerCollection — persist the webhook recording policy.
      webhooks: data.webhooks ? JSON.stringify(data.webhooks) : null,
      localized: data.localized === true ? 1 : 0,
      config_path: data.configPath,
      schema_hash: data.schemaHash,
      schema_version: data.schemaVersion ?? 1,
      migration_status: data.migrationStatus ?? "pending",
      last_migration_id: data.lastMigrationId,
      created_by: data.createdBy,
      hooks: data.hooks ? JSON.stringify(data.hooks) : null,
      created_at: now,
      updated_at: now,
    };

    const result = await tx.insert<DynamicCollectionRecord>(
      this.registryTableName,
      record,
      { returning: "*" }
    );
    // The stored schema version's count moves in the caller's transaction.
    await this.countWriteOn(tx);
    // A new row: until the caller commits, a read outside the transaction
    // finds none, and a missing row is never cached.
    clearRegistryRowCache();

    return this.deserializeRecord(result);
  }

  /**
   * Rename the physical table when a code-first collection's `dbName` changes, before the registry
   * names the new one. Renames when the old table is there and the new one is not; does nothing
   * when the old one is not there (boot creates the missing table).
   *
   * Refused, so the registry keeps naming the old table, when a table of the new name is there too
   * (renaming onto it would lose one of the two), when the database refuses the rename, and when
   * the tables cannot be read to decide: in each case the old table still holds the entries, and
   * recording the new name would serve the collection from a table that does not.
   *
   * @throws NextlyError `VALIDATION_ERROR` with a `TABLE_RENAME_REFUSED` entry naming both tables
   */
  private async renamePhysicalTable(
    oldTableName: string,
    newTableName: string,
    slug: string
  ): Promise<void> {
    let oldExists: boolean;
    let newExists: boolean;
    try {
      oldExists = await this.adapter.tableExists(oldTableName);
      newExists = await this.adapter.tableExists(newTableName);
    } catch (error) {
      throw tableRenameRefused(
        { slug, from: oldTableName, to: newTableName },
        "its tables could not be read to decide",
        error
      );
    }

    if (!oldExists) return;
    if (newExists) {
      throw tableRenameRefused(
        { slug, from: oldTableName, to: newTableName },
        `a table named '${newTableName}' is there too. Remove one of the two, or copy its rows across, then start again`
      );
    }
    try {
      const { dialect } = this.adapter.getCapabilities();
      const q = dialect === "mysql" ? "`" : '"';
      await this.adapter.executeQuery(
        `ALTER TABLE ${q}${oldTableName}${q} RENAME TO ${q}${newTableName}${q}`
      );
    } catch (error) {
      throw tableRenameRefused(
        { slug, from: oldTableName, to: newTableName },
        "the database refused the rename",
        error
      );
    }
  }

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

  private labelsChanged(
    codeLabels: { singular: string; plural: string } | undefined,
    existingLabels: unknown
  ): boolean {
    if (!codeLabels && !existingLabels) return false;
    if (!codeLabels || !existingLabels) return true;
    const existing =
      typeof existingLabels === "string"
        ? JSON.parse(existingLabels)
        : existingLabels;
    return (
      codeLabels.singular !== existing.singular ||
      codeLabels.plural !== existing.plural
    );
  }

  protected deserializeRecord(
    record: DynamicCollectionRecord | Record<string, unknown>
  ): DynamicCollectionRecord {
    const r = record as Record<string, unknown>;
    const labels = (r.labels || r.labels) as string | object;
    const fields = (r.fields || r.fields) as string | object;
    const admin = (r.admin || r.admin) as string | object | null;
    const versions = r.versions as string | object | null | undefined;
    const revalidate = r.revalidate as string | object | null | undefined;
    const webhooks = r.webhooks as string | object | null | undefined;
    const hooks = (r.hooks || r.hooks) as string | object | null;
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
      tableName,
      description: r.description as string | undefined,
      labels: typeof labels === "string" ? JSON.parse(labels) : labels,
      fields: typeof fields === "string" ? JSON.parse(fields) : fields,
      timestamps: r.timestamps as boolean,
      admin: admin
        ? typeof admin === "string"
          ? JSON.parse(admin)
          : admin
        : undefined,
      hooks: hooks
        ? typeof hooks === "string"
          ? JSON.parse(hooks)
          : hooks
        : undefined,
      source: r.source as CollectionSource,
      locked: r.locked as boolean,
      // Why: read the new status meta-column, defaulting to false for rows
      // written before this column existed (legacy data without status set).
      // SQLite returns 0/1 even with mode:"boolean" in some driver/dialect
      // combinations, so accept both shapes.
      status: r.status === 1 || r.status === true,
      // Parse the resolved versioning config (JSON string on the raw-insert
      // path / SQLite; already an object on pg/mysql jsonb). null when
      // unversioned or on rows written before this column existed.
      versions: versions
        ? typeof versions === "string"
          ? JSON.parse(versions)
          : versions
        : null,
      // Parse the cache-revalidation config (JSON string on the raw-insert path
      // / SQLite; already an object on pg/mysql jsonb). null when unset or on
      // rows written before this column existed.
      revalidate: revalidate
        ? typeof revalidate === "string"
          ? JSON.parse(revalidate)
          : revalidate
        : null,
      // Parse the webhook recording policy (JSON string on the raw-insert path
      // / SQLite; already an object on pg/mysql jsonb). null when unset or on
      // rows written before this column existed, which reads as recording.
      webhooks: webhooks
        ? typeof webhooks === "string"
          ? JSON.parse(webhooks)
          : webhooks
        : null,
      localized: r.localized === 1 || r.localized === true,
      // The workflow a Builder collection names; null when none, or on a row written before the
      // column existed.
      workflow: typeof r.workflow === "string" ? r.workflow : null,
      configPath,
      schemaHash,
      schemaVersion,
      migrationStatus: migrationStatus as MigrationStatus,
      lastMigrationId,
      createdBy,
      updatedAt: this.normalizeDbTimestamp(updatedAt) as string & Date,
      createdAt: this.normalizeDbTimestamp(createdAt) as string & Date,
    };
  }
}
