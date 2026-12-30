// What: re-reads nextly.config.ts and applies code-first schema deltas in
// the same process. Called from getNextly() when the HMR listener has
// flipped the reload flag.
//
// Why a helper: keeps init.ts clean. The actual config-loading + DDL apply
// flows through the F2 applyDesiredSchema pipeline.
//
// Safety stance (F4 Option E PR 4):
//   - Pure additive deltas (add table/column, default change) auto-apply.
//   - Drop+add pairs that the rename detector picks up as candidates flow
//     through to the pipeline so the clack PromptDispatcher can confirm
//     them in the terminal.
//   - Standalone drops (a removed field with no rename target), table
//     drops, and lossy type / NOT NULL changes are still skipped with a
//     warning. Until F5 ships a real Classifier, code-first has no
//     terminal UI for those, and silent auto-apply would lose data.
//   - Tables where drops > adds also get skipped: the dispatcher can only
//     match `min(drops, adds)` pairs, so the surplus drops would silently
//     become data loss even after the user confirms renames.
//     prompt, but ClackTerminalPromptDispatcher throws TTYRequiredError
//     which the pipeline maps to CONFIRMATION_REQUIRED_NO_TTY. We log
//     that and keep the dev server alive.

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import type { SQL } from "drizzle-orm";

import {
  declareClosedToSuperAdmin,
  declaredClosedMarks,
} from "../auth/access/closed-to-super-admin";
import type { LoadConfigResult } from "../cli/utils/config-loader";
import type {
  CollectionConfig,
  CollectionHooks,
} from "../collections/config/define-collection";
import { dropHeldBuilderWarning } from "../di/builder-problems-at-start";
import { container } from "../di/container";
import {
  judgeWorkflowsWithBuilderRows,
  loadBuilderEntities,
} from "../di/load-dynamic-tables";
import type { NextlyServiceConfig } from "../di/register";
import type { ResolvedAuditRetentionConfig } from "../domains/audit/retention-config";
import type { SeedResult } from "../domains/auth/services/permission-seed-service";
import type { CollectionDbOptions } from "../domains/collections/services/collection-db-options";
import {
  publishCollectionDbOptions,
  publishedCollectionDbOptions,
} from "../domains/collections/services/collection-id";
import { toCodeFirstCollectionConfig } from "../domains/collections/services/collection-sync-service";
import {
  declaredSlugsOf,
  withoutRemovedFromCode,
} from "../domains/dynamic-collections/services/removed-from-code";
import {
  publishDeclaredEntities,
  restoreDeclaredEntities,
} from "../domains/dynamic-collections/services/removed-from-code-writes";
import { withMigrationExcluded } from "../domains/field-groups/migration/sync-guard";
import { chooseTypeColumns } from "../domains/field-groups/storage/resolve-storage-names";
import type { I18nTransitionKind } from "../domains/i18n/migration/transition-state";
import {
  publishesPerLanguage,
  storesPerLanguage,
} from "../domains/i18n/per-language-storage";
import { participatingOwners } from "../domains/public-addresses/participants";
import { publishRetentionPolicies } from "../domains/retention/published-policies";
import {
  clearActiveExtensionSchema,
  getActiveConfiguredPlugins,
  setActiveConfiguredPlugins,
  setActiveExtensionSchema,
} from "../domains/schema/extension/active-schema";
import { getActiveExtensionSchema } from "../domains/schema/extension/build-extension-schema";
import { compileAndPublishExtensionSchema } from "../domains/schema/extension/publish";
import { registerExtensionTables } from "../domains/schema/extension/register-tables";
import {
  collectionOwner,
  pluginCollectionSources,
  pluginEntitySources,
} from "../domains/schema/migrate/plugin/plugin-collection-sources";
import { createApplyDesiredSchema } from "../domains/schema/pipeline/apply";
import { RealClassifier } from "../domains/schema/pipeline/classifier/classifier";
import { hasRelationSwitches } from "../domains/schema/pipeline/companion-shape-switches";
import { extractDatabaseNameFromUrl } from "../domains/schema/pipeline/database-url";
import { desiredCollectionTable } from "../domains/schema/pipeline/desired-collection-table";
import {
  buildDesiredTableFromComponentFields,
  buildDesiredTableFromFields,
} from "../domains/schema/pipeline/diff/build-from-fields";
import { diffSnapshots } from "../domains/schema/pipeline/diff/diff";
import { introspectLiveSnapshot } from "../domains/schema/pipeline/diff/introspect-live";
import type {
  NextlySchemaSnapshot,
  Operation,
  TableSpec,
} from "../domains/schema/pipeline/diff/types";
import {
  columnsByTable,
  heldBackChanges,
  noteHeldBackServed,
  keptScopeFields,
} from "../domains/schema/pipeline/kept-scope-fields";
import { RealPreCleanupExecutor } from "../domains/schema/pipeline/pre-cleanup/executor";
import {
  ttyRequiredDetail,
  ttyRequiredRenames,
} from "../domains/schema/pipeline/prompt-dispatcher/errors";
import { PushSchemaPipeline } from "../domains/schema/pipeline/pushschema-pipeline";
import type {
  MigrationJournal,
  PromptDispatcher,
} from "../domains/schema/pipeline/pushschema-pipeline-interfaces";
import {
  noopMigrationJournal,
  noopPreRenameExecutor,
} from "../domains/schema/pipeline/pushschema-pipeline-stubs";
import {
  holdRecordedAtStart,
  recordFieldsOnto,
  registryRows,
  takeRecordedAtStart,
  type RecordedAtStart,
} from "../domains/schema/pipeline/recorded-fields";
import {
  configTheCodeOwns,
  configWithRecordedHandOvers,
  mergeRegisteredCollectionsSafely,
  mergeRegisteredEntities,
  withoutHandedToBuilder,
} from "../domains/schema/pipeline/registered-collections";
import { RegexRenameDetector } from "../domains/schema/pipeline/rename-detector";
import type {
  DesiredCollection,
  DesiredFieldGroup,
  DesiredSchema,
  DesiredSingle,
} from "../domains/schema/pipeline/types";
import {
  currentWithheldScopeFields,
  publishWithheldScopeFields,
} from "../domains/schema/pipeline/withheld-scope-fields";
import { DrizzleStatementExecutor } from "../domains/schema/services/drizzle-statement-executor";
import { generateRuntimeSchema } from "../domains/schema/services/runtime-schema-generator";
import {
  refusedConfiguredSiblingFields,
  siblingClashMessage,
} from "../domains/schema/sibling-fields";
import { readIdentifierCaseRules } from "../domains/schema/utils/read-identifier-case";
import type { IdentifierCaseRules } from "../domains/schema/utils/resolve-catalog-name";
import { resolveCollectionTableName } from "../domains/schema/utils/resolve-table-name";
// Resolve the versioning config on the HMR sync path so a `versions` change
// while `next dev` is running persists without a restart (parity with di/register).
import { resolveVersionsConfig } from "../domains/versions/resolve-config";
import { storedWebhookRecording } from "../domains/webhooks/builder-webhooks";
import { setWebhookAuditEnabled } from "../domains/webhooks/recording-activation";
import {
  pruneRemovedCodeFirstRecording,
  setWebhookRecording,
  type WebhookRecordingScope,
} from "../domains/webhooks/recording-policy";
import { collectPluginContributedSlugs } from "../domains/webhooks/recording-provenance";
import { resolveWebhookRecording } from "../domains/webhooks/resolve-recording-config";
import { setAdminComponentPlugins } from "../domains/widgets/declaration/component-map-store";
import type { DeferrableEntityKind } from "../domains/widgets/deferred-entities";
import {
  currentWorkflowJudgement,
  judgeWorkflowAttachments,
  publishWorkflowJudgement,
  workflowFallbackWarning,
  type ConfiguredComponent,
  type WorkflowJudgement,
} from "../domains/workflows/registry";
import { describeError } from "../errors/index";
import { NextlyError } from "../errors/nextly-error";
import { getActiveHookRegistry } from "../hooks/hook-registry";
import { reregisterCollectionHooks } from "../hooks/register-collection-hooks";
import {
  reregisterSingleHooks,
  singleHookNamespace,
} from "../hooks/register-single-hooks";
import type { HookOwner } from "../hooks/types";
import { keepAITasksOf } from "../plugins/ai-tasks/registry";
import {
  currentConfiguredExtensions,
  publishConfiguredExtensions,
} from "../plugins/extended-types";
import { getInitializedPlugins } from "../plugins/initialized-plugins";
import type { PluginDefinition } from "../plugins/plugin-context";
import { publishPluginDependencies } from "../plugins/plugin-dependencies";
import type { RevalidateConfig } from "../revalidation/types";
import { getProductionNotifier } from "../runtime/notifications/index";
import { STORAGE_FORMAT } from "../schemas/storage-format";
import type { VersionsConfig } from "../schemas/versions/types";
import { FieldGroupSchemaService } from "../services/field-groups/field-group-schema-service";
import { refusedConfiguredAddresses } from "../shared/address-rule";
import { appDatabaseUrl } from "../shared/lib/database-url";
import { consoleLogger } from "../shared/types";
import type { SanitizedNextlyConfig } from "../shared/types/config";
import type { SingleHooks } from "../singles/config/types";

import {
  movesHeldBack,
  reloadedEntities,
  withMovesHeldBack,
} from "./code-first-moves";
import {
  type TypeChangedEntity,
  typeChangesHeldBack,
} from "./code-first-type-changes";
import type { DriftInputs } from "./drift-block";
import { driftReportAllowed } from "./drift-gate";
import { planFieldGroupReload } from "./field-group-reload-plan";
import { clearLiveSnapshots, setLiveSnapshot } from "./schema-snapshot-cache";
import { bootSeedingFollows } from "./seed-permissions";
import { rewrittenSlugs, unwrittenSlugs } from "./sync-outcome";
import {
  strandedDropReason,
  underscoredColumnHint,
} from "./underscored-single-columns";

// Service-resolver shape. Defaulted to the real getService at runtime;
// tests inject a lighter-weight resolver to avoid pulling DI internals.
// Return value is `unknown` because ESLint's no-redundant-type-constituents
// rule rejects `unknown | Promise<unknown>`; `unknown` already includes
// Promises and the call site awaits the result so both shapes work.
type ServiceResolver = (name: string) => unknown;

type LoggerLike = {
  warn: (msg: string) => void;
  info: (msg: string) => void;
  error: (msg: string) => void;
};

// Minimal duck-typed shape for the database adapter — only the readonly
// `dialect` property and `getDrizzle()` method we invoke. Matches the
// public surface of DrizzleAdapter; full type imported from
// adapter-drizzle would couple this module to the adapter package.
interface AdapterLike {
  readonly dialect: "postgresql" | "mysql" | "sqlite";
  getDrizzle<T = unknown>(): T;
  // Needed to resolve which field-group registry this database holds: the
  // storage migration renames it, so the name is read from the catalog rather
  // than spelled here.
  listTables(): Promise<string[]>;
  // The registry read goes through the adapter's statement path so the driver
  // envelopes are normalised in one place rather than per caller.
  queryStatement<T = Record<string, unknown>>(statement: SQL): Promise<T[]>;
  // Needed to provision the localized companion below: creating the table and adding
  // columns to it are both DDL, and the status backfill that accompanies a new `_status`
  // column is a write.
  executeQuery<T = unknown>(sql: string, params?: unknown[]): Promise<T[]>;
  // Whether the server can key the per-language unique index a translated unique field needs.
  getCapabilities(): ReturnType<DrizzleAdapter["getCapabilities"]>;
  // Holds one connection for a statement the companion reconcile builds from the catalog.
  transaction: DrizzleAdapter["transaction"];
}

/** An entity the configuration names: one without a slug cannot be addressed. */
function hasSlug<T extends { slug?: string }>(
  entity: T
): entity is T & { slug: string } {
  return typeof entity.slug === "string";
}

type CollectionDef = {
  slug?: string;
  tableName?: string;
  fields?: unknown[];
  /** Declared lifecycle hooks; re-registered from the reloaded config. */
  hooks?: CollectionHooks;
  labels?: { singular?: string; plural?: string };
  description?: string;
  timestamps?: boolean;
  admin?: unknown;
  dbName?: string;
  status?: boolean;
  /** i18n: localized collections omit translatable cols from main + register a companion. */
  localized?: boolean;
  /** Compound indexes, carried into the desired schema the reload applies. */
  indexes?: DesiredCollection["indexes"];
  /** Content-versioning option; persisted (resolved) to dynamic_collections.versions. */
  versions?: boolean | VersionsConfig;
  /** Webhook recording opt-out; resolved into the process-level recording policy. */
  webhooks?: boolean | { record?: boolean };
  /** Cache-revalidation config; persisted to dynamic_collections.revalidate. */
  revalidate?: RevalidateConfig;
  /** Id generator and client-supplied ids; published in memory by the sync. */
  db?: CollectionDbOptions;
};

type SingleDef = {
  slug?: string;
  fields?: unknown[];
  /** Declared lifecycle hooks; re-registered from the reloaded config. */
  hooks?: SingleHooks;
  label?: { singular?: string } | string;
  description?: string;
  admin?: unknown;
  dbName?: string;
  status?: boolean;
  /** i18n flag; persisted to dynamic_singles.localized. */
  localized?: boolean;
  /** Content-versioning option; persisted (resolved) to dynamic_singles.versions. */
  versions?: boolean | VersionsConfig;
  /** Webhook recording opt-out; resolved into the process-level recording policy. */
  webhooks?: boolean | { record?: boolean };
  /** Cache-revalidation config; persisted to dynamic_singles.revalidate. */
  revalidate?: RevalidateConfig;
};

type ComponentDef = {
  slug?: string;
  fields?: unknown[];
  label?: { singular?: string } | string;
  description?: string;
  admin?: unknown;
};

/**
 * The slugs of one kind whose registry row may now say `applied`.
 *
 * 🔴 A successful apply leaves a row saying `pending` in TWO ways, and the
 * pre-apply snapshot only sees one of them. The registry defaults a NEW row to
 * `pending`, which the absent-table half below catches. But the update ALSO
 * RESETS an EXISTING row to `pending` whenever the fields or the status flag
 * change -- and the DDL for that change is precisely what the apply just
 * performed. Such a table was present before the apply, so `!liveByTable.has`
 * skips it, and the row goes on reporting an outstanding migration for a table
 * already at the new shape until a restart re-marks it.
 *
 * That row is not merely cosmetic. Anything deciding whether an entity's table
 * can be queried reads it -- the widget source refresh does -- so a field edit
 * under `next dev` silently withdrew that entity's widget source, and with it
 * every card set to it, from the dashboard for the rest of the session.
 *
 * The edited set is taken from the SYNC'S OWN REPORT rather than from the
 * snapshot, because the snapshot answers "did this table exist before the
 * apply": the right question for a table the pipeline CREATED and the wrong
 * one for a table it ALTERED.
 *
 * 🔴 A DEFERRED entity is excluded from BOTH halves, and the metadata sync
 * cannot tell you which those are. `deferredEntities` holds a target whose
 * diff threw -- omitted from the desired schema outright, so the apply never
 * carried its DDL -- and one whose change classified unsafe, where auto-apply
 * is deliberately skipped and the terminal says so. In both cases the reload
 * SAW the entity and decided not to migrate it.
 *
 * The sync payload, though, is built from every configured entity, so a
 * deferred one whose fields changed still comes back in `updated`. Marking
 * that `applied` would state the opposite of what the reload just decided --
 * and, through the same queryability check this feeds, publish cards against
 * the shape the reload explicitly declined to apply.
 *
 * One function for both kinds of content, because the two registries reset
 * and report the same way and a single's row was re-marked from the snapshot
 * half alone: an edited single stayed `pending`, and its source and card were
 * withdrawn for the rest of the dev session.
 */
function migratedSlugs(
  kind: DeferrableEntityKind,
  syncResult: unknown,
  targets: ReadonlyArray<{ slug: string; tableName: string }>,
  liveByTable: ReadonlyMap<string, unknown>,
  deferredEntities: ReadonlySet<string>
): Set<string> {
  const isDeferred = (slug: string): boolean =>
    deferredEntities.has(`${kind}:${slug}`);
  // 🔴 A slug the sync REFUSED is excluded from both halves as firmly as a
  // deferred one, and for a reason the in-process deferral cannot cover. The
  // DDL moved that table and the registry kept its old field list, so
  // `applied` is the opposite of what just happened -- and unlike the deferral
  // set, which lives only in this process, the label PERSISTS. After a restart
  // the set is gone, the row still reads `applied`, and the stale field list
  // is republished against the table it no longer describes.
  //
  // Read from the sync's OWN report rather than passed in beside it: the
  // result naming the rows it rewrote is the result naming the rows it could
  // not, so asking it twice cannot disagree with itself.
  const refused = new Set(unwrittenSlugs(syncResult));
  const withheld = (slug: string): boolean =>
    isDeferred(slug) || refused.has(slug);
  const migrated = new Set<string>(
    rewrittenSlugs(syncResult).filter(slug => !withheld(slug))
  );
  for (const target of targets) {
    if (!liveByTable.has(target.tableName) && !withheld(target.slug)) {
      migrated.add(target.slug);
    }
  }
  return migrated;
}

/**
 * Records that each row's migration is done. Non-fatal per slug: migration
 * status is metadata only, and one row's failed write must not stop the next.
 */
async function markApplied(
  registry: {
    updateMigrationStatus(slug: string, status: string): Promise<unknown>;
  },
  slugs: Iterable<string>
): Promise<void> {
  for (const slug of slugs) {
    try {
      await registry.updateMigrationStatus(slug, "applied");
    } catch {
      // Non-fatal: migration status is metadata only.
    }
  }
}

/**
 * Publishes, for one kind, the slugs whose registry description and table this
 * reload knows to DISAGREE -- what a consumer deciding what a query may NAME
 * has to be told.
 *
 * Two ways to disagree, and both withhold. A refused DDL leaves metadata AHEAD
 * of the table: the sync writes the new field list for every configured entity
 * and the apply carried none of it. A per-entity metadata FAILURE leaves it
 * behind: the DDL applied and the registry kept the old field list, so a
 * source built from it names columns a confirmed rename has already moved.
 * Either way a card drawn from that source queries a shape the table does not
 * have, and a missing card is the better answer.
 *
 * 🔴 Called from THAT KIND'S OWN metadata sync path, after its sync ran, and
 * never from the other kind's. The two syncs succeed or fail on their own: a
 * collection sync that threw says nothing about the singles sync beside it,
 * which still writes a refused single's new fields -- so a publication gated
 * on the collection path left that single's deferral unrecorded and its
 * source advertising columns its table does not have.
 *
 * Replacing the set is what lets a later reload lift a refusal: every entity
 * of the kind not named here had its DDL applied and its metadata stored in
 * the same pass.
 */
async function publishDeferred(
  kind: DeferrableEntityKind,
  deferredEntities: ReadonlySet<string>,
  metadataFailed: Iterable<string> = []
): Promise<void> {
  const { setDeferredEntities } = await import(
    "../domains/widgets/deferred-entities"
  );
  setDeferredEntities(kind, [
    ...new Set([
      ...[...deferredEntities]
        .filter(entity => entity.startsWith(`${kind}:`))
        .map(entity => entity.slice(`${kind}:`.length)),
      ...metadataFailed,
    ]),
  ]);
}

/**
 * How a registry sync this reload runs seeds permissions: a start's reload
 * leaves them to the start's own seeding while that is still to come
 * (`bootSeedingFollows`), so a development start ensures each permission once.
 * Any other reload seeds, as an HMR save always has: a save landing while some
 * start holds the gate cannot know whether that start's seeding has already
 * read the registry, so an entity the save adds could be missed by it.
 */
function seedingOptions(atStart: boolean): { seedPermissions: boolean } {
  return { seedPermissions: !(atStart && bootSeedingFollows()) };
}

// Minimal duck-typed surfaces of registry services used here.
interface CollectionRegistrySurface {
  syncCodeFirstCollections(
    configs: unknown[],
    options?: { seedPermissions?: boolean }
  ): Promise<unknown>;
  // All registered collections (code + UI) — keeps UI-created ones in the
  // desired schema so drizzle-kit doesn't treat them as orphan drops. Optional
  // so partial resolver fakes still satisfy the type.
  getAllCollections?(): Promise<
    Array<{
      slug?: string;
      tableName?: string;
      fields?: unknown[];
      status?: boolean;
      localized?: boolean;
      source?: string;
      configPath?: string | null;
    }>
  >;
  updateMigrationStatus(slug: string, status: string): Promise<unknown>;
}
interface SingleRegistrySurface {
  syncCodeFirstSingles(
    configs: unknown[],
    options?: { seedPermissions?: boolean }
  ): Promise<unknown>;
  // Refresh the live code-first config snapshot the default resolver reads, so
  // an HMR-added single or changed function default is honoured. `keepPriorFor`
  // holds the slugs whose sync failed, so their prior snapshot is retained.
  // Optional for partial resolver fakes.
  setCodeFirstSingles?(
    singles: unknown[],
    options?: { keepPriorFor?: ReadonlySet<string> }
  ): void;
  // Drop removed singles from the live default snapshot BEFORE any reload path
  // can abort, so a removed-but-readable single can't auto-create from stale
  // function defaults. Optional for partial resolver fakes.
  pruneCodeFirstSingles?(presentSlugs: ReadonlySet<string>): void;
  updateMigrationStatus(slug: string, status: string): Promise<unknown>;
  // See CollectionRegistrySurface.getAllCollections — same orphan-drop guard,
  // for UI-created singles. Optional for partial resolver fakes.
  getAllSingles?(): Promise<
    Array<{
      slug?: string;
      tableName?: string;
      fields?: unknown[];
      status?: boolean;
      localized?: boolean;
      source?: string;
    }>
  >;
}
/**
 * The slugs whose single sync failed. `syncCodeFirstSingles` resolves with an
 * `errors[]` (per-single failures) rather than rejecting, so a partial failure
 * is read from there; those slugs keep their prior default snapshot.
 */
function failedSingleSlugs(syncResult: unknown): Set<string> {
  // Narrowed to the writes that did NOT land, for the reason `unwrittenSlugs`
  // states: a slug the sync pushed onto `created` or `updated` before its
  // permission seeding threw is in BOTH lists, and its row is current. Reading
  // `errors` alone kept that single's PRIOR snapshot over metadata that had
  // already advanced.
  return new Set(unwrittenSlugs(syncResult));
}

/**
 * Evict removed singles from the live default snapshot, keyed on the slugs the
 * new config still declares. Runs EARLY on every reload — before the empty-
 * target return, the metadata-only branch, the DDL apply, and every abort path
 * (introspection failure, deferred/failed schema apply) — so a removed single's
 * registry row (which stays readable) can never auto-create from stale function
 * defaults even when a later `setCodeFirstSingles` never runs. Remove-only, so
 * it never pairs a surviving single's new fields with stale serialized metadata.
 * Non-fatal: a missing registry just leaves the snapshot for the next reload.
 */
async function pruneRemovedSingleDefaults(
  resolve: ServiceResolver,
  presentSingles: SingleDef[]
): Promise<void> {
  try {
    const singleReg = (await resolve(
      "singleRegistryService"
    )) as SingleRegistrySurface;
    const presentSlugs = new Set(
      presentSingles
        .map(single => single.slug)
        .filter((slug): slug is string => typeof slug === "string")
    );
    singleReg.pruneCodeFirstSingles?.(presentSlugs);
  } catch {
    // DI not initialised or the registry is absent — nothing to prune.
  }
}

interface ComponentRegistrySurface {
  /**
   * The sync reports a group it could not write in `errors` rather than throwing, so a caller that
   * only catches would take an unwritten group for a synced one (`componentSyncErrors`).
   */
  syncCodeFirstComponents(configs: unknown[]): Promise<unknown>;
  // See CollectionRegistrySurface.getAllCollections — same orphan-drop guard,
  // for UI-created components (components have no status column). Optional.
  getAllComponents?(): Promise<
    Array<{
      slug?: string;
      tableName?: string;
      fields?: unknown[];
      localized?: boolean;
    }>
  >;
}
/**
 * The groups a code-first sync reported it could not write, as `slug: error` lines. Empty for a
 * result that reports none, including one from a registry that returns nothing.
 */
function componentSyncErrors(result: unknown): string[] {
  const errors = (result as { errors?: unknown } | undefined)?.errors;
  if (!Array.isArray(errors)) return [];
  return errors.map(entry => {
    const { slug, error } = (entry ?? {}) as {
      slug?: unknown;
      error?: unknown;
    };
    return `${String(slug)}: ${String(error)}`;
  });
}

interface SchemaRegistrySurface {
  registerDynamicSchema(
    tableName: string,
    table: unknown,
    edges?: ReadonlyArray<unknown>
  ): void;
  /** Removes a table the config no longer declares. */
  retractDynamicSchema(tableName: string): void;
}
interface CollectionsHandlerSurface {
  refreshCollectionSchema(tableName: string, freshTable: unknown): void;
}

// Minimal field shape passed to buildDesiredTableFromFields. Mirrors the
// MinimalFieldDef in build-from-fields.ts (kept duck-typed here to avoid
// importing private types).
interface MinimalField {
  name: string;
  type: string;
  required?: boolean;
}

// Default resolver: lazy-imports DI to avoid a circular import with init.ts.
async function defaultResolver(name: string): Promise<unknown> {
  const { getService } = await import("../di/service-access");
  // The DI key types are a fixed map; we cast through the resolver edge.
  return getService(name as Parameters<typeof getService>[0]);
}

// Build the code-first registry-sync payload for collections. Shared by the
// post-DDL sync and the metadata-only (no-DDL) HMR path so a change to
// registry-only metadata (versions/localized/status/labels/description) reaches
// the registry too, not just schema (DDL) changes.
//
// Each collection carries its origin, by the rule a start gives it (`collectionOwner`): a
// slug a plugin contributes is `plugin:<name>`, any other the app's own `code`. Required, so no
// route sends a plugin's collection as the app's: a record the reload creates keeps the origin it
// is created with, and a plugin's collection over a record the Schema Builder was handed is the
// plugin's to write, which only its origin tells (`builderOwnsDeclared`).
function buildCollectionSyncPayload(
  collections: CollectionDef[],
  plugins: SourcedPlugins | undefined
) {
  const sources = pluginEntitySources(plugins ?? []);
  // The projection every sync route shares; see `toCodeFirstCollectionConfig`.
  return collections
    .filter((c): c is CollectionDef & { slug: string } => !!c.slug)
    .map(c => toCodeFirstCollectionConfig(c, collectionOwner(sources, c.slug)));
}

/** The plugins a configuration declares, as far as which entities each contributes. */
type SourcedPlugins = Parameters<typeof pluginCollectionSources>[0];

// Build the code-first registry-sync payload for singles (see above).
function buildSingleSyncPayload(
  singles: SingleDef[],
  plugins: SourcedPlugins | undefined
) {
  const sources = pluginEntitySources(plugins ?? []).singles;
  return singles
    .filter((s): s is SingleDef & { slug: string } => !!s.slug)
    .map(s => {
      const labelStr =
        typeof s.label === "string"
          ? s.label
          : (s.label?.singular ??
            s.slug
              .split(/[-_]/)
              .map((w: string) => w.charAt(0).toUpperCase() + w.slice(1))
              .join(" "));
      return {
        slug: s.slug,
        // Its origin, as each collection's payload carries it.
        source: sources.get(s.slug) ?? ("code" as const),
        label: labelStr,
        fields: s.fields ?? [],
        description: s.description,
        tableName: s.dbName,
        admin: s.admin,
        status: s.status === true,
        localized: s.localized === true,
        versions: resolveVersionsConfig(s.versions, s.status),
        // Forward the cache-revalidation config verbatim (no resolver).
        revalidate: s.revalidate,
        // Mirror the recording opt-out onto the registry row (same reason as
        // collections above).
        webhooks: storedWebhookRecording(s.webhooks),
      };
    });
}

// Normalize code-first components to the registry sync shape. Shared by the DDL
// path and the metadata-only path so a component's metadata (e.g. a `hidden`
// field flag, which drives webhook payload stripping) stays in step either way.
function buildComponentSyncPayload(
  components: ComponentDef[],
  plugins: SourcedPlugins | undefined
) {
  const sources = pluginEntitySources(plugins ?? []).fieldGroups;
  return components
    .filter((c): c is ComponentDef & { slug: string } => !!c.slug)
    .map(c => {
      const labelStr =
        typeof c.label === "string"
          ? c.label
          : (c.label?.singular ??
            c.slug
              .split(/[-_]/)
              .map((w: string) => w.charAt(0).toUpperCase() + w.slice(1))
              .join(" "));
      return {
        slug: c.slug,
        // Its origin, as each collection's payload carries it.
        source: sources.get(c.slug) ?? ("code" as const),
        label: labelStr,
        fields: c.fields ?? [],
        description: c.description,
        admin: c.admin,
        // i18n: forward the localized master switch — otherwise the reload flips
        // a localized component's flag OFF every HMR/boot.
        localized: (c as { localized?: boolean }).localized === true,
      };
    });
}

// Metadata-only registry sync for the no-DDL HMR path: a `versions`/`localized`/
// status/labels edit produces no schema operations, so the main flow's
// `if (!hasChanges) return` would otherwise skip persistence until a restart.
// The registry syncs change-detect internally and no-op when nothing changed;
// this runs only when nextly.config.ts changes (not on every HMR tick).
// Returns per-scope success. The caller republishes each scope's recording
// policy only when that scope's sync succeeded, so a failed sync never leaves a
// new recording decision active while the mutation services still read the old
// field tree (which drives sensitive-field stripping) — and one scope's failure
// does not block the other's committed decisions.
async function syncCodeFirstMetadataOnly(
  resolve: ServiceResolver,
  newConfig: {
    collections?: CollectionDef[];
    singles?: SingleDef[];
    fieldGroups?: ComponentDef[];
    plugins?: SourcedPlugins;
  },
  logger?: LoggerLike,
  // Whether this is a start's reload, which may leave seeding to the start.
  atStart = false
): Promise<{
  collections: boolean;
  /** Collections whose metadata was not written, as the sync reported them. */
  failedCollections: ReadonlySet<string>;
  singles: boolean;
  components: boolean;
  /**
   * Singles whose metadata was refused individually. The sync keeps their prior
   * snapshot rather than failing the whole scope, so the scope flag stays true
   * while these particular entities still describe themselves the old way.
   */
  failedSingles: ReadonlySet<string>;
}> {
  let failedSingles: ReadonlySet<string> = new Set<string>();
  let failedCollections: ReadonlySet<string> = new Set<string>();
  let collections = true;
  let singles = true;
  let components = true;
  try {
    const registry = (await resolve(
      "collectionRegistryService"
    )) as CollectionRegistrySurface;
    const payload = buildCollectionSyncPayload(
      newConfig.collections ?? [],
      newConfig.plugins
    );
    // 🔴 The RESULT decides, not merely the absence of a throw. This sync
    // reports a per-collection failure by resolving a `SyncResult` carrying
    // `errors[]`, exactly as the singles sync below does -- so awaiting it and
    // discarding the answer read a partial failure as a clean pass. Anything
    // gated on `collections` then acted on metadata that had not landed: the
    // recording policies would publish against a stale field tree, and the
    // refusal set would be cleared while a reverted collection's registry row
    // still held fields its table never received.
    const result =
      payload.length > 0
        ? await registry.syncCodeFirstCollections(
            payload,
            seedingOptions(atStart)
          )
        : undefined;
    const failed = unwrittenSlugs(result);
    failedCollections = new Set(failed);
    if (failed.length > 0) {
      collections = false;
      logger?.warn(
        `[Nextly HMR] metadata-only collection sync failed for ${failed.join(", ")}`
      );
    }
  } catch (err) {
    collections = false;
    logger?.warn(
      `[Nextly HMR] metadata-only collection sync failed: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
  try {
    const singleReg = (await resolve(
      "singleRegistryService"
    )) as SingleRegistrySurface;
    const payload = buildSingleSyncPayload(
      newConfig.singles ?? [],
      newConfig.plugins
    );
    let failedSlugs = new Set<string>();
    if (payload.length > 0) {
      failedSlugs = failedSingleSlugs(
        await singleReg.syncCodeFirstSingles(payload, seedingOptions(atStart))
      );
    }
    failedSingles = failedSlugs;
    // Refresh the live default source after the sync: successful singles adopt
    // the new config; a single whose sync failed keeps its prior snapshot so its
    // new fields never pair with stale serialized metadata.
    singleReg.setCodeFirstSingles?.(newConfig.singles ?? [], {
      keepPriorFor: failedSlugs,
    });
  } catch (err) {
    singles = false;
    logger?.warn(
      `[Nextly HMR] metadata-only single sync failed: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
  // A component's metadata (e.g. a `hidden` field flag) can change with no
  // schema diff and drives webhook payload stripping, so sync it here too — the
  // caller gates the recording policy on this before activating a new decision.
  try {
    const compReg = (await resolve(
      "fieldGroupRegistryService"
    )) as ComponentRegistrySurface;
    const payload = buildComponentSyncPayload(
      newConfig.fieldGroups ?? [],
      newConfig.plugins
    );
    if (payload.length > 0) {
      const failed = componentSyncErrors(
        await compReg.syncCodeFirstComponents(payload)
      );
      if (failed.length > 0) {
        components = false;
        logger?.warn(
          `[Nextly HMR] metadata-only component sync left groups unwritten:\n  - ${failed.join("\n  - ")}`
        );
      }
    }
  } catch (err) {
    components = false;
    logger?.warn(
      `[Nextly HMR] metadata-only component sync failed: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
  return { collections, failedCollections, singles, components, failedSingles };
}

/**
 * Publish one scope's recording decisions from the reloaded config. The two
 * directions have asymmetric safety, so they are gated differently:
 *
 * - Opt-OUTS (`record: false`) are applied UNCONDITIONALLY, even when this
 *   scope's metadata sync failed or was deferred. Turning recording OFF builds
 *   no payload and reads no field tree, so a just-loaded privacy opt-out is safe
 *   to honor immediately — and MUST be, or a reload that flips `webhooks` to
 *   `false` while an unrelated diff is deferred would keep leaking events.
 * - Opt-INS (`record: true`, including a removed slug reverting to the default)
 *   DO read the field tree when a payload is later expanded, so they are applied
 *   ONLY when `synced` is true. Otherwise expansion would strip against a stale
 *   component/field tree and could emit a value that is now hidden. Pruning a
 *   removed code-first slug reverts it to the recording default, so it is an
 *   opt-in and waits on `synced` too. Plugin-sourced decisions are never pruned.
 */
function publishScopeRecording(
  scope: WebhookRecordingScope,
  entities: Array<{
    slug?: string;
    webhooks?: CollectionDef["webhooks"];
  }>,
  pluginSlugs: Set<string>,
  synced: boolean,
  /** Whether an entity keeps its prior policy: still present, so never pruned, and given no opt-in. */
  keepsPrior: (slug: string) => boolean = () => false
): void {
  // Provenance comes from the plugin contribution list, not `admin.isPlugin`:
  // a plugin's opt-out must be tagged `plugin` so the prune below never removes
  // it, even when the plugin never sets that presentation flag.
  const sourceOf = (slug: string): "code" | "plugin" =>
    pluginSlugs.has(slug) ? "plugin" : "code";

  // Opt-outs first, always: safe regardless of sync state (recording is off).
  // The curated `emit` is NOT attached here: it reads the field tree to strip
  // secrets from its payload, so it waits on `synced` exactly like an opt-in
  // (attached below). Otherwise a reload that adds `emit` while making a field
  // newly sensitive could ship the stale field's value unstripped.
  for (const e of entities) {
    if (!e.slug) continue;
    const resolved = resolveWebhookRecording(e.webhooks);
    if (resolved.record === false) {
      setWebhookRecording(scope, e.slug, false, sourceOf(e.slug));
    }
  }

  // Opt-ins and removed-slug pruning only once the field tree is in step.
  if (!synced) return;
  const present = new Set<string>();
  for (const e of entities) {
    if (e.slug) present.add(e.slug);
  }
  pruneRemovedCodeFirstRecording(scope, present);
  for (const e of entities) {
    if (!e.slug || keepsPrior(e.slug)) continue;
    const resolved = resolveWebhookRecording(e.webhooks);
    if (resolved.record === true) {
      setWebhookRecording(scope, e.slug, true, sourceOf(e.slug), resolved.emit);
    } else if (resolved.emit) {
      // Re-publish the opt-out WITH its curated emit now that the field tree is
      // in step, so the curated payload strips against current metadata.
      setWebhookRecording(
        scope,
        e.slug,
        false,
        sourceOf(e.slug),
        resolved.emit
      );
    }
  }
}

/**
 * Republish the webhook recording policy from the reloaded config, so a live
 * `webhooks` opt-out/opt-in takes effect without a restart.
 *
 * Called at two points, by design, with different `scopes`:
 *   - BEFORE introspection with both scopes `false` — publishes only the
 *     privacy-critical OPT-OUTS (which need no field tree) so they take effect
 *     even if a later step of this reload (introspection, an unsafe diff, the
 *     apply) aborts. Opt-INs are suppressed by the false flags.
 *   - AFTER each scope's metadata sync succeeds with that scope `true` — adds
 *     the OPT-INS (and removed-slug pruning), which DO read the field tree, so a
 *     reload whose schema apply fails never leaves a recording opt-in ahead of
 *     the still-old runtime field tree.
 *
 * Per-scope on purpose: `scopes` names the entity kinds whose metadata sync
 * actually succeeded, so a PARTIAL reload (collections synced, singles/component
 * failed) still activates the committed collections' opt-ins instead of holding
 * them hostage to an unrelated failure. Opt-OUTS ignore the gate entirely (see
 * {@link publishScopeRecording}), which is what makes the pre-sync call safe.
 */
function republishRecordingPolicies(
  newConfig: {
    collections?: CollectionDef[];
    singles?: SingleDef[];
    plugins?: unknown[];
  },
  scopes: { collections: boolean; singles: boolean },
  /**
   * Entities deferred this reload, as `<kind>:<slug>`: their table and registry row keep the
   * stored shape, so they keep the recording policy published for it and gain no opt-in or `emit`
   * the new configuration adds, whose stripping would read fields they do not have yet.
   */
  deferred: ReadonlySet<string> = new Set()
): void {
  const pluginCollections = collectPluginContributedSlugs(
    newConfig.plugins,
    "collections"
  );
  const pluginSingles = collectPluginContributedSlugs(
    newConfig.plugins,
    "singles"
  );
  publishScopeRecording(
    "collection",
    newConfig.collections ?? [],
    pluginCollections,
    scopes.collections,
    slug => deferred.has(`collection:${slug}`)
  );
  publishScopeRecording(
    "single",
    newConfig.singles ?? [],
    pluginSingles,
    scopes.singles,
    slug => deferred.has(`single:${slug}`)
  );
}

/**
 * Build the hook work a reloaded config implies, WITHOUT applying any of it.
 *
 * Returned as a thunk the caller runs only once the reload has landed. Applying
 * it up front would publish a handler before the schema it was written against
 * exists: peer requests keep being served from the cached instance while a
 * reload is in flight, so one of them can run the new hook against the old
 * table -- reading a field the save has only just added, say -- and no later
 * rollback can undo a request that has already been answered. Deferring shrinks
 * that window to the gap between the DDL landing and this thunk running.
 *
 * Nothing here is optimistic, so an abandoned reload needs no undo: it simply
 * never calls the thunk.
 */
/**
 * Whether a reload advanced the runtime in every dimension it touched, which is
 * the condition for publishing the config's hook edits.
 *
 * A reload reapplies part of a boot, and the parts fail independently: a diff
 * can be refused for one entity while the rest apply, and a field-tree sync can
 * fail for a scope or for individual singles while the DDL lands. Each failure
 * leaves some state behind the config the handlers were written against -- a
 * refused diff leaves a table without the column a handler sets, an unsynced
 * field tree leaves the mutation services validating and serializing against
 * the previous fields, so a value a handler supplies for a new field is
 * dropped. Publishing into any of those states runs a handler against state it
 * does not match.
 *
 * So this is deliberately all-or-nothing rather than a per-entity judgement.
 * The dimensions are not per-entity to begin with -- a component-tree or
 * collection-scope sync failure covers every entity at once -- and a rule that
 * publishes one entity's handlers while withholding another's has to assume the
 * two cannot interact, which nothing enforces. The cost is that a hook edit
 * sharing a save with a refused schema change waits for the next save; a hook
 * edit alone changes no table, so its reload is clean and it applies
 * immediately, which is the case the dev loop is built around.
 */
function reloadAdvancedEverything(dimensions: ReloadDimensions): boolean {
  return (
    (dimensions.deferredEntities?.size ?? 0) === 0 &&
    dimensions.collections &&
    dimensions.singles &&
    dimensions.components &&
    dimensions.failedSingles.size === 0
  );
}

/** What a reload that ran its metadata sync knows about how far each part of it got. */
interface ReloadDimensions {
  /** Entities whose schema change the diff gate refused. Absent where no schema apply ran. */
  deferredEntities?: ReadonlySet<string>;
  /** The collection field-tree sync completed. */
  collections: boolean;
  /** Collections the sync reported individually as not written. */
  failedCollections: ReadonlySet<string>;
  /** The single field-tree sync completed. */
  singles: boolean;
  /** The component (field-group) tree synced; a failure here taints both scopes. */
  components: boolean;
  /** Singles the sync reported individually as failed. */
  failedSingles: ReadonlySet<string>;
}

/**
 * The entities a reload held back, read from the same dimensions `reloadAdvancedEverything` reads,
 * per entity where the reload says which: the deferred ones, and those whose registry write did not
 * land. A kind whose sync failed with no report of which entities it reached is held back whole,
 * since any of its rows may still describe the previous fields.
 */
function entitiesHeldBack(dimensions: ReloadDimensions): EntitiesHeldBack {
  const deferred = [...(dimensions.deferredEntities ?? [])];
  const heldBack = (
    kind: "collection" | "single" | "fieldGroup",
    synced: boolean,
    failed: ReadonlySet<string>
  ): ReadonlySet<string> | "all" =>
    !synced && failed.size === 0
      ? "all"
      : new Set([
          ...deferred
            .filter(entity => entity.startsWith(`${kind}:`))
            .map(entity => entity.slice(`${kind}:`.length)),
          ...failed,
        ]);
  return {
    collections: heldBack(
      "collection",
      dimensions.collections,
      dimensions.failedCollections
    ),
    singles: heldBack("single", dimensions.singles, dimensions.failedSingles),
    fieldGroups: heldBack("fieldGroup", dimensions.components, new Set()),
  };
}

function stageConfigHooks(newConfig: {
  collections?: CollectionDef[];
  singles?: SingleDef[];
  plugins?: unknown[];
}): () => void {
  const disabledPlugins = (newConfig.plugins ?? []).filter(
    plugin => (plugin as { enabled?: boolean }).enabled === false
  );

  // A slug is what the registry keys on, so an entity without one cannot have
  // had hooks registered for it and has nothing to replace.
  // `init` does not re-run on a reload, so a plugin switched from disabled to
  // enabled has no services and no subscriptions -- registering the hooks its
  // collections declare would put handlers live that depend on both. Enabled in
  // the config is not the same as running in this process, and only the second
  // makes its hooks safe. An unknown set (registration has not happened yet)
  // means no basis to exclude anyone.
  // Only reconciled when the config actually carries a plugin list. An absent
  // key is no information, and treating it as "every plugin is gone" would
  // suspend the lot -- a far worse failure than the one being fixed. An EMPTY
  // list is information, and does mean they are all gone.
  const declaredPlugins = Array.isArray(newConfig.plugins)
    ? newConfig.plugins
    : undefined;

  const initialized = getInitializedPlugins();
  const runningNames = declaredPlugins
    ? declaredPlugins
        .filter(plugin => (plugin as { enabled?: boolean }).enabled !== false)
        .map(plugin => (plugin as { name?: string }).name)
        .filter((name): name is string => !!name)
        .filter(name => initialized?.has(name) ?? true)
    : undefined;
  const stillRunning = runningNames
    ? new Set(runningNames.map((name): HookOwner => `plugin:${name}`))
    : undefined;
  // Entities contributed by a plugin the config enables but the process never
  // started are left out too, alongside the ones it disables.
  const notRunning = declaredPlugins
    ? declaredPlugins.filter(plugin => {
        const name = (plugin as { name?: string }).name;
        if (!name) return false;
        return !runningNames?.includes(name);
      })
    : [];

  const disabledCollections = collectPluginContributedSlugs(
    notRunning.length > 0 ? notRunning : disabledPlugins,
    "collections"
  );
  const collections = (newConfig.collections ?? []).filter(
    (collection): collection is CollectionDef & { slug: string } =>
      !!collection.slug && !disabledCollections.has(collection.slug)
  );

  const disabledSingles = collectPluginContributedSlugs(
    notRunning.length > 0 ? notRunning : disabledPlugins,
    "singles"
  );
  const singles = (newConfig.singles ?? []).filter(
    (single): single is SingleDef & { slug: string } =>
      !!single.slug && !disabledSingles.has(single.slug)
  );

  // A plugin that is no longer running must stop running EVERYTHING it
  // contributed. Its declarations are handled by leaving them out of the
  // rebuild below. Its `ctx.hooks.on` registrations cannot be: `init` does not
  // re-run on a config reload, so removing them would leave re-enabling the
  // plugin in the same session short of its handlers until a restart. They are
  // suspended instead, so both directions work without one.
  //
  // Which plugins are still running is decided by the new config; WHICH OWNERS
  // EXIST is not, and cannot be. A plugin deleted from the config outright is
  // absent from it entirely, so a set derived from the config alone could never
  // name it and it would keep running -- and, worse, deleting a plugin that was
  // previously disabled would actively resume it. So the candidates come from
  // the registry and the config only says which of them survive.

  return () => {
    // The registry service registration actually bound its handlers to, which
    // is not always the process-global singleton: a caller may supply its own,
    // and replacing handlers anywhere else would leave the live registry
    // running the ones it was supposed to lose while the edited ones sit where
    // nothing reads them. Resolved at commit time, so a registration that
    // happened during the reload is still the one that gets written to.
    const registry = getActiveHookRegistry();

    // What the re-registration below is going to rebuild: every entity the
    // config declares, because this thunk runs only for a reload that advanced
    // every dimension.
    const rebuilt = new Set<string>([
      ...collections.map(collection => collection.slug),
      ...singles.map(single => singleHookNamespace(single.slug)),
    ]);

    // Everything else the config currently owns handlers for, which the
    // re-registration will NOT put back and so has to remove.
    //
    // Two ways a namespace lands here. An entity deleted or renamed in the
    // config keeps its handlers, and its table is deliberately retained rather
    // than dropped -- `nextly prune` is what removes an orphan -- so it stays
    // addressable and would go on running hooks the config no longer declares.
    // A plugin switched to `enabled: false` is the same shape: its declarations
    // registered under the config's ownership while it was enabled, and merely
    // leaving it out of the rebuild removes nothing.
    for (const namespace of registry.collectionsOwnedBy("code")) {
      if (!rebuilt.has(namespace)) {
        registry.clearCollectionOwnedBy(namespace, "code");
      }
    }

    reregisterCollectionHooks(collections, registry);
    reregisterSingleHooks(singles, registry);

    // Recomputed whole rather than mutated, so an owner that is running again
    // resumes by simply not appearing -- nothing has to remember what a
    // previous reload suspended, and the set cannot drift.
    if (stillRunning) {
      // Two sources, because neither alone is complete. The registry names
      // owners that hold registrations, which is what catches a plugin deleted
      // from the config entirely. The initialized list names plugins that ran
      // `init`, which is what catches one whose FIRST `ctx.hooks.on` call has
      // not happened yet -- a plugin registering lazily from a route or a timer
      // would otherwise be absent here and its later handler would run despite
      // being switched off.
      const candidates = new Set<HookOwner>([
        ...registry
          .registeredOwners()
          .filter((owner): owner is HookOwner => owner.startsWith("plugin:")),
        ...[...(initialized ?? [])].map((name): HookOwner => `plugin:${name}`),
      ]);
      registry.setSuspendedOwners(
        [...candidates].filter(owner => !stillRunning.has(owner))
      );
      // The same plugins' AI tasks: listed and run only while their plugin
      // still runs, kept for the plugin being turned on again.
      keepAITasksOf(new Set(runningNames ?? []));
      // A plugin switched off, or on again, may change which plugins keep
      // public addresses unique: the set is read now, as this reload leaves
      // it, and kept after the reload in the order reloads ran, never
      // failing it.
      const owners = participatingOwners();
      void import("../domains/public-addresses/participation")
        .then(({ queueParticipation }) => queueParticipation(owners))
        .catch((error: unknown) => {
          consoleLogger.warn(
            `[Nextly] The plugins keeping public addresses could not be recorded after a reload: ${String(error)}`
          );
        });
    }
  };
}

/** Whether the reload is a change before any entity's diff is judged (see its call). */
function startsAsChange(
  extensionSchemaChanged: boolean,
  leaving: readonly unknown[]
): boolean {
  return extensionSchemaChanged || leaving.length > 0;
}

/**
 * The companion pass before the apply (`ensureLocalizedCompanionsForReload`), unless a field leaving
 * translation was refused: then nothing runs, and the refused entities stop the reload as a copy
 * that could not complete does, before anything changes.
 */
async function unlessLeavingRefused(
  refused: readonly string[],
  pass: () => ReturnType<typeof ensureLocalizedCompanionsForReload>
): ReturnType<typeof ensureLocalizedCompanionsForReload> {
  if (refused.length > 0) {
    return {
      preservationFailed: [...refused],
      restoreFailed: [],
      schemaChanged: false,
    };
  }
  return pass();
}

/**
 * Create, and bring into step, the `_locales` companion of every localized collection, single
 * and field group in the reloaded config.
 *
 * It does NOT seed existing content into the companion. `ensureCompanionTable` is
 * creation-only and leaves whatever is already on the main table where it is, so a successful
 * reload is not evidence that default-locale data has been carried across — enabling
 * localization on an entity that already has content still leaves that content unreadable
 * until the transition seeds it. Copying it is the gated pipeline's job.
 *
 * The reload path is the `next dev` counterpart to the CLI's `ensureLocalizedCompanions`: it is
 * where a config edit lands when the app is running under plain `next dev` rather than
 * `nextly db:sync --watch`. `ensureCompanionTable` is idempotent, so entities that already have
 * their companion cost one introspection each.
 *
 * Never throws: a companion that cannot be provisioned must not take down a config reload. The
 * write guard in the mutation services is what protects content in the meantime.
 */
async function ensureLocalizedCompanionsForReload(
  adapter: AdapterLike,
  config: {
    collections?: unknown[];
    singles?: unknown[];
    fieldGroups?: unknown[];
    localization?: { defaultLocale?: string };
  },
  /**
   * Stored physical table name per field-group slug.
   *
   * 🔴 A companion is named after the table it belongs to, so deriving the main
   * table's name here derives the companion's too — and after the storage
   * migration that names `comp_<slug>_locales` beside a live `fg_<slug>`,
   * provisioning an empty companion the entity's reads never consult while the
   * real one is left to drift. The reload already resolved these once; this is
   * that answer, not a second guess at it.
   */
  fieldGroupTables: ReadonlyMap<string, string>,
  // `<kind>:<slug>` for every entity whose schema change was classified unsafe (or whose diff
  // threw) this cycle, so it was NOT applied. Those must be skipped: creating a companion for
  // a transition that has not happened is worse than leaving it absent. The Schema Builder
  // later applies the real transition, and `buildCompanionTransitionStatements` decides
  // whether to SEED the existing main-table values by looking at whether the companion is
  // already there. Finding one — empty, created from a config that was never applied — sends
  // it down the plain reconcile branch instead, and the default-locale content is lost.
  //
  // Deliberately per entity rather than a single "something was deferred" flag: entities whose
  // schema IS in step still need provisioning on this pass, and skipping them wholesale
  // reintroduces the missing-companion window this function exists to close.
  deferred: ReadonlySet<string> = new Set(),
  /**
   * Which side of the schema apply this pass runs on.
   *
   * `beforeApply` exists because enabling localization removes the translatable columns from the
   * entity's desired main table, so the apply wants to DROP them. Running only afterwards means
   * the copy either never happens (the drop was classified destructive and the entity deferred)
   * or happens too late (the operator confirmed, and the values are already gone). This pass
   * therefore copies first, which makes the drop that follows harmless.
   *
   * It is restricted to entities whose main table already exists, because those are the only ones
   * that can hold content worth copying — and because a companion carries a foreign key to its
   * main table, which a brand-new entity does not have until the apply creates it. Those are left
   * to `afterApply`, which is also where column reconciliation belongs: the apply is what adds the
   * columns a reconcile would be looking for.
   */
  phase: "beforeApply" | "afterApply" = "afterApply"
): Promise<{
  preservationFailed: string[];
  restoreFailed: string[];
  schemaChanged: boolean;
}> {
  // Entities whose content could not be copied into their companion. The caller must not let the
  // apply run for these: the copy is the only thing standing between the apply's DROP and the
  // values it would take with it.
  const preservationFailed: string[] = [];
  // Whether any translations table was refused or could not be brought into step this reload, in
  // either phase: what the date-column conversion after the pass waits on.
  let companionRefused = false;
  // Entities whose content could not be copied BACK onto main when localization was turned off.
  // The caller must not publish the non-localized configuration for these: the app would read the
  // stale main values, accept edits on them, and a later successful retry would copy the
  // companion's older values over the top.
  const restoreFailed: string[] = [];
  // Whether this pass altered any main table. A transition can relax a retained column, and on
  // SQLite — which cannot change nullability at all — it drops one instead. The caller cached a
  // live snapshot before this ran, and the pipeline reuses it, so an apply working from that
  // snapshot would re-emit a DROP for a column that is already gone.
  let schemaChanged = false;
  // Same policy the CLI applies: production schema changes belong to `nextly migrate`.
  if (process.env.NODE_ENV === "production")
    return { preservationFailed, restoreFailed, schemaChanged };

  const {
    ensureCompanionTable,
    reconcileCompanionColumns,
    versionScopeForEntityKind,
    mainTableExists,
    resolveCompanionSeedDebt,
    survivingCompanionRefusal,
  } = await import("../domains/i18n/runtime/companion-io");
  const { resolveCollectionTableName } = await import(
    "../domains/schema/utils/resolve-table-name"
  );
  const { resolveSingleTableName } = await import(
    "../domains/singles/services/resolve-single-table-name"
  );
  // Every entity as the registry records it before this reload's metadata sync rewrites it, which
  // every pass of this function runs before. It tells an entity whose translation this reload
  // starts, and a field it newly translates, from what was translated before.
  const { readRecordedEntities, recordedBeforeOf } = await import(
    "../domains/i18n/migration/recorded-before"
  );
  const recordedBefore = await readRecordedEntities(
    adapter as unknown as DrizzleAdapter,
    config,
    error =>
      consoleLogger.warn(
        `[nextly] The registry could not be read, so no translations column is judged this reload: ${error instanceof Error ? error.message : String(error)}`
      )
  );

  type Localizable = {
    slug?: string;
    dbName?: string;
    localized?: boolean;
    status?: boolean;
    fields?: { name: string; type: string; localized?: boolean }[];
  };
  // The kind prefixes the `deferred` keys, because a collection and a single may share a slug
  // and only one of them may have been deferred. It is also part of the transition record's
  // key, for the same reason, so it is typed rather than left an open string.
  const groups: [
    I18nTransitionKind,
    Localizable[],
    (e: Localizable) => string,
  ][] = [
    [
      "collection",
      (config.collections ?? []) as Localizable[],
      e => resolveCollectionTableName(e.slug!, e.dbName),
    ],
    [
      "single",
      (config.singles ?? []) as Localizable[],
      e => resolveSingleTableName({ slug: e.slug!, dbName: e.dbName }),
    ],
    [
      "fieldGroup",
      // Only the groups whose table the reload resolved. One it left out is one whose storage it
      // could not read, and a name derived for it would address a table that may not be there.
      ((config.fieldGroups ?? []) as Localizable[]).filter(
        e => e.slug !== undefined && fieldGroupTables.has(e.slug)
      ),
      e => fieldGroupTables.get(e.slug!)!,
    ],
  ];

  // Where transitions are recorded. Resolved whether or not the app names a default locale: an app
  // that has just removed its `localization` block still has companions to unwind, and asking for a
  // locale first would hide exactly those entities.
  const {
    bindTransitionRecorder,
    resolveTransitionStore,
    transitionDefaultLocale,
  } = await import("../domains/i18n/migration/transition-recorder");
  const { beginI18nTransition, settleI18nTransition } = await import(
    "../domains/i18n/migration/transition-state"
  );
  const transitionStore = await resolveTransitionStore(adapter);
  // The same store, plus the locale a newly created companion gets recorded with.
  // `AdapterLike` is a narrow view of the registered adapter, which is a
  // `DrizzleAdapter` at runtime.
  const transitions = bindTransitionRecorder(
    transitionStore,
    await transitionDefaultLocale(adapter as unknown as DrizzleAdapter, config)
  );

  for (const [kind, entities, resolveTableName] of groups) {
    for (const entity of entities) {
      if (!entity.slug) continue;
      if (deferred.has(`${kind}:${entity.slug}`)) continue;
      // Restored only when its translatable values no longer belong in a companion: an entity that
      // is not translatable, on a site that does not keep every translatable field per language.
      if (!storesPerLanguage(entity)) {
        // Turning localization off is a transition too. Only the Schema Builder used to perform
        // it, so an entity localized from configuration and then un-localized kept its content in
        // a companion nothing reads any more, and fell back to whatever the main table held before
        // it was localized. Restoring runs after the apply, which is what puts those columns back.
        if (phase === "afterApply") {
          const { restoreDisabledCompanion } = await import(
            "../domains/i18n/runtime/restore-companion"
          );
          await restoreDisabledCompanion(
            adapter,
            {
              kind,
              slug: entity.slug,
              tableName: resolveTableName(entity),
              fields: entity.fields ?? [],
              dialect: adapter.dialect,
              defaultLocale: transitions?.defaultLocale,
              store: transitionStore,
            },
            error => {
              restoreFailed.push(entity.slug!);
              consoleLogger.error(
                `[nextly] Could not restore "${entity.slug}" from its translations table after ` +
                  `localization was turned off. Its content is still in ` +
                  `${resolveTableName(entity)}_locales: ` +
                  `${error instanceof Error ? error.message : String(error)}`
              );
            }
          );
        }
        continue;
      }
      const tableName = resolveTableName(entity);
      if (
        phase === "beforeApply" &&
        !(await mainTableExists(adapter, tableName))
      ) {
        // Nothing to preserve and nothing to hang a foreign key on yet. The post-apply pass
        // creates this entity's companion once the apply has produced its main table.
        continue;
      }
      // Before copying anything into a translations table that survived turning translation
      // off: a column there that can no longer hold its field keeps the apply from running.
      if (phase === "beforeApply") {
        const refused = await survivingCompanionRefusal(adapter, {
          builtBy: "codeFirst",
          tableName,
          fields: entity.fields ?? [],
          dialect: adapter.dialect,
          recordedBefore: recordedBeforeOf(recordedBefore, kind, entity.slug),
        });
        if (refused) {
          preservationFailed.push(entity.slug);
          consoleLogger.warn(
            `[nextly] Could not prepare the translations table for "${entity.slug}". ` +
              `Nothing was copied into it: ${refused.message}`
          );
          continue;
        }
      }
      const provisioned = await ensureCompanionTable(
        adapter,
        {
          // The HMR path applies a config edit, so the table is the pipeline's.
          builtBy: "codeFirst" as const,
          slug: entity.slug,
          tableName,
          fields: entity.fields ?? [],
          dialect: adapter.dialect,
          status: publishesPerLanguage(entity),
          // Turns creation into a transition: content already on the main table is
          // copied in as this locale's rows, instead of being left behind an empty
          // companion that reads null.
          sourceLocale: transitions?.defaultLocale,
          // Written before the DDL rather than after a successful return: MySQL commits DDL
          // implicitly, so a crash in between would leave a companion the next run treats as
          // pre-existing and never records. It is also what makes a failed copy recoverable.
          recordTransition: transitions
            ? () =>
                beginI18nTransition(transitions, {
                  kind,
                  slug: entity.slug!,
                  sourceLocale: transitions.defaultLocale,
                })
            : undefined,
          // Lets an existing companion be finished rather than skipped. `enabling` means an
          // earlier run created the table and did not complete the copy; `restored` means the
          // companion outlived a disable, so its default-locale rows describe a main table that
          // has been authoritative ever since and must be overwritten rather than trusted.
          seedIncomplete: transitions
            ? () =>
                resolveCompanionSeedDebt(transitions, kind, entity.slug!, {
                  defaultLocale: transitions.defaultLocale,
                })
            : undefined,
          settleTransition: transitions
            ? token =>
                settleI18nTransition(transitions, {
                  kind,
                  slug: entity.slug!,
                  // The claim this settles, handed back by whichever of the two callbacks above
                  // made it. A settlement that did not name one would close whatever claim it
                  // found, including one taken over while this copy ran.
                  token,
                })
            : undefined,
        },
        error => {
          if (phase === "beforeApply") preservationFailed.push(entity.slug!);
          companionRefused = true;
          consoleLogger.warn(
            `[nextly] Could not prepare the translations table for "${entity.slug}". ` +
              `Writes in a non-default locale will be refused until it exists: ` +
              `${error instanceof Error ? error.message : String(error)}`
          );
        }
      );
      // Creating the table is not enough on its own: `ensureCompanionTable` returns
      // immediately when one already exists, so marking a FURTHER field localized on an
      // already-localized entity takes the no-DDL path, syncs its metadata, and leaves the
      // companion a column short — the write then splits that value into a column that is not
      // there. The CLI sync reconciles for the same reason; the HMR path needs it too.
      //
      // Safe here despite issuing DDL, because the production guard at the top of this
      // function has already returned: this runs only under `next dev`. The reconcile is
      // additive, so it never removes a column even when a field stops being localized.
      //
      // A transition ran, so the main table may no longer look the way the caller's cached
      // snapshot says. Only tracked before the apply — afterwards there is no apply left to
      // mislead.
      if (provisioned && phase === "beforeApply") schemaChanged = true;
      // Skipped before the apply, which is what creates the columns a reconcile would be looking
      // for. Running it early would compare the companion against a main table the apply has not
      // finished shaping.
      if (phase === "beforeApply") continue;
      const columnsInStep = await reconcileCompanionColumns(
        adapter,
        {
          // Same config-edit path as the companion creation above.
          builtBy: "codeFirst" as const,
          slug: entity.slug,
          tableName: resolveTableName(entity),
          fields: entity.fields ?? [],
          dialect: adapter.dialect,
          status: publishesPerLanguage(entity),
          // Decides whether `_updated_at` can be seeded from version history for this
          // entity kind; a kind with no history correctly seeds nothing.
          versionScope: versionScopeForEntityKind(kind),
          recordedBefore: recordedBeforeOf(recordedBefore, kind, entity.slug),
          // A container's overlay column added now is seeded as the default language's text.
          defaultLocale: transitions?.defaultLocale,
        },
        error => {
          companionRefused = true;
          consoleLogger.warn(
            `[nextly] Could not update the translations table for "${entity.slug}". ` +
              `Newly translatable fields may fail to save until it is in step: ` +
              `${error instanceof Error ? error.message : String(error)}`
          );
        },
        message => {
          consoleLogger.warn(
            `[nextly] The translations table for "${entity.slug}": ${message}`
          );
        }
      );
      // Its per-language unique indexes, once its columns are in step. Best-effort, as above, and
      // not after a column failure: a refused column is not the field's to index.
      if (!columnsInStep) {
        companionRefused = true;
        continue;
      }
      const { reconcileCompanionUniqueIndexes } = await import(
        "../domains/i18n/runtime/companion-unique-reconcile"
      );
      await reconcileCompanionUniqueIndexes(
        adapter,
        {
          builtBy: "codeFirst" as const,
          tableName: resolveTableName(entity),
          fields: entity.fields ?? [],
        },
        error => {
          companionRefused = true;
          consoleLogger.warn(
            `[nextly] Could not index the translations table for "${entity.slug}". ` +
              `Unique translated fields are not enforced in each language until it is: ` +
              `${error instanceof Error ? error.message : String(error)}`
          );
        }
      );
    }
  }

  // Each translated date column an earlier release made with a time zone, of every entity the
  // registry holds, converted as the development sync converts it: only after the apply (or on a
  // reload with no schema change), so a reload whose apply is then refused has converted nothing,
  // and only once this pass refused nothing and brought every translations table into step. Best-effort like the rest of the reload: a failure is told, and the next one retries.
  if (
    phase === "afterApply" &&
    !companionRefused &&
    preservationFailed.length === 0 &&
    restoreFailed.length === 0
  ) {
    try {
      const { convertZonedDateCompanions } = await import(
        "../domains/i18n/runtime/zoned-date-companions"
      );
      await convertZonedDateCompanions(
        adapter as unknown as Parameters<typeof convertZonedDateCompanions>[0],
        {
          convert: true,
          onNotice: message => consoleLogger.info(`[nextly] ${message}`),
        }
      );
    } catch (error) {
      consoleLogger.warn(
        `[nextly] Could not convert a translated date column: ` +
          `${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  return { preservationFailed, restoreFailed, schemaChanged };
}

// Reload entry point. resolver is optional and exists primarily for tests.
// dispatcher is also test-only: injects a fake PromptDispatcher (e.g., one
// that records prompts and auto-confirms) so tests don't need a real TTY.
/**
 * Serialize reloads across every caller.
 *
 * The reload captures the field-type registry, then `loadConfig` clears and
 * rebuilds that same process-global. Two runs overlapping would let one capture
 * a registry the other is halfway through replacing, and an abandoned run would
 * then restore a set that was never live. HMR already refuses to schedule while
 * its own reload is pending, but `boot-apply` calls straight through without
 * marking anything in flight, so HMR and boot can still meet.
 *
 * Serialized by queueing one trailing run, not by handing the caller the run
 * already going. A caller arriving mid-run represents an edit that run may have
 * read the file too early to see, and the HMR flag is drained before the call —
 * so returning the in-flight promise would drop that edit until the next save
 * or a restart. One trailing run is enough however many callers arrive: they
 * all want the state after the last of them.
 */
const globalForReload = globalThis as unknown as {
  __nextly_reloadInFlight?: Promise<ReloadOutcome>;
  __nextly_reloadQueued?: Promise<ReloadOutcome>;
};

/**
 * How a reload ended. `"refused"`: another process held the schema lock, or a
 * storage migration was in flight, so nothing was read or applied and trying
 * again later can succeed; or `NODE_ENV` is `production`, where a reload never
 * applies and nothing was read either. `"finished"`: everything else, including a reload
 * that failed and logged why; another try reads the same files and fails the
 * same way.
 */
export type ReloadOutcome = "refused" | "finished";

/**
 * The entities of each kind a reload left behind its declaration: the slugs whose schema change
 * was deferred or whose registry write did not land, or every entity of the kind where its sync
 * failed as a whole and reported nothing per entity.
 */
interface EntitiesHeldBack {
  collections: ReadonlySet<string> | "all";
  singles: ReadonlySet<string> | "all";
  fieldGroups: ReadonlySet<string> | "all";
}

const NOTHING_HELD_BACK: EntitiesHeldBack = {
  collections: new Set(),
  singles: new Set(),
  fieldGroups: new Set(),
};

/**
 * Make a landed reload's collections, Singles and field groups the ones the services'
 * configuration holds (`config` in the container), the configuration the start registered them
 * from. A later reload of the definitions registers the configuration's own entities over their
 * registry rows from there (`registerConfigTablesQuietly`), so it takes them as they now stand,
 * not as the process started with them: one copy, replaced, and nothing else keeping the entities.
 *
 * A reload that landed in part names what it held back. Those entities keep the definitions the
 * configuration already held, since their tables or registry rows did not move; every other entity
 * takes its new one, since its table and row did. Overlaying the held-back entity's new definition
 * would describe a row that was never written, and keeping an advanced entity's old one would put
 * its previous fields back over the row it has.
 */
function adoptCommittedEntities(
  config: SanitizedNextlyConfig,
  heldBack: EntitiesHeldBack = NOTHING_HELD_BACK
): void {
  if (!container.has("config")) return;
  const live = container.get<NextlyServiceConfig>("config");
  const next: NextlyServiceConfig = {
    ...live,
    collections: advancedEntities(
      live.collections,
      config.collections,
      heldBack.collections
    ),
    singles: advancedEntities(live.singles, config.singles, heldBack.singles),
    fieldGroups: advancedEntities(
      live.fieldGroups,
      config.fieldGroups,
      heldBack.fieldGroups
    ),
  };
  // `register`, not `registerSingleton`: a singleton already built keeps its first instance, and
  // the start's configuration has been read by now. The factory hands out the one object.
  container.register<NextlyServiceConfig>("config", () => next);
}

/**
 * The reloaded configuration's workflows, put in force together: the judgement made from them
 * published, and the workflows it lists (`defineConfig({ workflows })`) adopted into the
 * configuration the services read, so a Schema Builder save after the reload is judged, and its
 * workflows followed, by the definitions the reload landed rather than the start's.
 */
function adoptReloadedWorkflows(
  judgement: WorkflowJudgement,
  config: SanitizedNextlyConfig | undefined
): void {
  publishWorkflowJudgement(judgement);
  if (config === undefined || !container.has("config")) return;
  const live = container.get<NextlyServiceConfig>("config");
  const next: NextlyServiceConfig = { ...live, workflows: config.workflows };
  container.register<NextlyServiceConfig>("config", () => next);
}

/**
 * Bring review state into line with the workflows a reload landed (`followRegisteredWorkflows`,
 * the one reconciliation a start, `nextly migrate` and a Builder save run), where the reload
 * changed them: a workflow it removed detaches its collections' review state, recorded, so
 * restoring the workflow later starts afresh rather than making an old approval current again; a
 * stage rename it adds moves the parts left in the old name. The permissions of each entity it
 * attached or changed are then seeded, and the scheduled releases the workflows cover checked
 * again, as a start does both. A reload that leaves every workflow,
 * definition, stage rename and attachment as it was (most reloads) reads and writes nothing here
 * (`registriesAlike`). The reload has landed by now, so a failure is logged, not thrown: the next
 * start follows.
 */
async function followReloadedWorkflows(
  previous: WorkflowJudgement,
  next: WorkflowJudgement
): Promise<void> {
  if (!container.has("adapter")) return;
  try {
    // Loaded when a reload lands workflows: the sweep reaches the review-state graph, which the
    // process holds once loaded.
    const [
      { followRegisteredWorkflows, registriesAlike },
      { recheckReleasesInWorkflowScopes },
    ] = await Promise.all([
      import("../domains/workflows/follow-registered"),
      import("../domains/workflows/release-recheck-signal"),
    ]);
    if (registriesAlike(previous.registered, next.registered)) return;
    await followRegisteredWorkflows(
      container.get<DrizzleAdapter>("adapter"),
      next.registered.values()
    );
    await seedReloadedAttachments(previous, next);
    // A workflow the reload attached or changed turns the publish gate on, or withdraws approvals,
    // for documents a scheduled release may already hold: checked again now, as a start checks
    // them, so such a release stops before its moment rather than failing at it.
    await recheckReleasesInWorkflowScopes();
  } catch (error) {
    consoleLogger.warn(
      `The reloaded workflows are in force, but their review state was not brought into line with them; the next start does it: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

/**
 * Each collection and Single `next` attaches to a workflow it was not attached to in `previous`, or
 * to one whose definition changed: those whose step permissions the reload may have added.
 */
function reattachedEntities(
  previous: WorkflowJudgement,
  next: WorkflowJudgement
): Array<{ kind: "collection" | "single"; slug: string }> {
  const keyed = (judgement: WorkflowJudgement) =>
    new Map(
      [...judgement.registered.values()].flatMap(entry => [
        ...entry.collections.map(
          slug => [`collection:${slug}`, entry.definitionHash] as const
        ),
        ...entry.singles.map(
          slug => [`single:${slug}`, entry.definitionHash] as const
        ),
      ])
    );
  const before = keyed(previous);
  return [...keyed(next)]
    .filter(([key, hash]) => before.get(key) !== hash)
    .map(([key]) => {
      const [kind, ...slug] = key.split(":");
      return {
        kind: kind === "single" ? "single" : "collection",
        slug: slug.join(":"),
      };
    });
}

/**
 * Seeds the permissions of each entity the reload attached or whose workflow it changed
 * (`reattachedEntities`), now that its judgement is published: a step's permission, a Builder
 * entity's above all, which no entity sync of this reload seeds, exists as soon as the step asks
 * for it, so it can be granted. A failure is logged: the next start seeds every entity.
 */
async function seedReloadedAttachments(
  previous: WorkflowJudgement,
  next: WorkflowJudgement
): Promise<void> {
  if (!container.has("permissionSeedService")) return;
  const seeder = container.get<{
    seedCollectionPermissions(
      slug: string
    ): Promise<Pick<SeedResult, "errors">>;
    seedSinglePermissions(slug: string): Promise<Pick<SeedResult, "errors">>;
  }>("permissionSeedService");
  const notSeeded = (detail: string) =>
    consoleLogger.warn(
      `The reloaded workflows are in force, but the permissions their steps check were not all seeded; the next start seeds them: ${detail}`
    );
  try {
    // The seeder counts a permission it could not insert rather than throwing,
    // so a failed insert shows only in each result's `errors`.
    const failed: string[] = [];
    for (const entity of reattachedEntities(previous, next)) {
      const result = await (entity.kind === "collection"
        ? seeder.seedCollectionPermissions(entity.slug)
        : seeder.seedSinglePermissions(entity.slug));
      if (result.errors > 0) failed.push(`${entity.kind} ${entity.slug}`);
    }
    if (failed.length > 0) notSeeded(`failed for ${failed.join(", ")}`);
  } catch (error) {
    notSeeded(error instanceof Error ? error.message : String(error));
  }
}

/**
 * One kind's entities after a reload: the loaded list in its order, with each held-back entity
 * replaced by the definition held before, or left out where there was none (an entity the reload
 * added and then held back has no table or row to describe). An entity the save removed is gone,
 * as it is from a reload that landed whole.
 */
function advancedEntities<Entity extends { slug?: string }>(
  live: readonly Entity[] | undefined,
  loaded: Entity[] | undefined,
  heldBack: ReadonlySet<string> | "all"
): Entity[] | undefined {
  if (heldBack === "all") return live === undefined ? undefined : [...live];
  if (heldBack.size === 0 || loaded === undefined) return loaded;
  const before = new Map((live ?? []).map(entity => [entity.slug, entity]));
  return loaded.flatMap(entity => {
    if (entity.slug === undefined || !heldBack.has(entity.slug)) {
      return [entity];
    }
    const kept = before.get(entity.slug);
    return kept === undefined ? [] : [kept];
  });
}

/**
 * The terminal's prompt dispatcher, loaded at its first dispatch and kept for
 * the rest of the apply. Most reloads ask nothing, and the prompt brings the
 * CLI's prompt and error reporting with it.
 */
function terminalPromptDispatcher(
  /** What a drop's listing says of a column (`strandedDropReason`): the reload's own Singles'. */
  dropReason?: (table: string, column: string) => string | undefined
): PromptDispatcher {
  let loaded: Promise<PromptDispatcher> | undefined;
  return {
    async dispatch(args) {
      loaded ??= import(
        "../domains/schema/pipeline/prompt-dispatcher/clack-terminal"
      ).then(
        // A reload runs inside the development server: a lossy type change clears its values only
        // under the consent naming its column, never on a question.
        ({ ClackTerminalPromptDispatcher }) =>
          new ClackTerminalPromptDispatcher(undefined, {
            asksAboutTypeChanges: false,
            dropReason,
          })
      );
      return (await loaded).dispatch(args);
    },
  };
}

/**
 * The dispatcher a reload hands its push when the caller gives none: the terminal's, told of the
 * reloaded configuration's Singles, so a drop of one's column an earlier release made under the
 * wrong name is named as such wherever the push asks or refuses for its consent
 * (`strandedDropReason`). A Single without a slug names no table, so it is left out; a reload
 * with no configuration in hand tells it of none.
 */
function reloadPromptDispatcher(
  config:
    | {
        singles?: readonly {
          slug?: string;
          dbName?: string;
          fields?: unknown[];
          status?: boolean;
          localized?: boolean;
        }[];
      }
    | undefined,
  dialect: SupportedDialect
): PromptDispatcher {
  return terminalPromptDispatcher(
    strandedDropReason(
      (config?.singles ?? []).flatMap(single =>
        single.slug === undefined ? [] : [{ ...single, slug: single.slug }]
      ),
      dialect
    )
  );
}

/** What a reload is asked with. */
interface ReloadOptions {
  resolver?: ServiceResolver;
  dispatcher?: PromptDispatcher;
  /**
   * The reload a development start runs (`runBootTimeApplyIfDev`), not an HMR
   * save. It lands without comparing the schema when every declared entity is
   * unchanged since the last development start brought it in line, and the
   * extension schema is unchanged: the start has checked them already.
   */
  atStart?: boolean;
}

export function reloadNextlyConfig(
  opts?: ReloadOptions
): Promise<ReloadOutcome> {
  // Checked before the running one: the queued run is cleared inside its own
  // continuation, which is a microtask later than the running one's cleanup.
  // A caller landing in between would otherwise start a second concurrent run
  // alongside the queued one.
  const queued = globalForReload.__nextly_reloadQueued;
  if (queued) return queued;

  const running = globalForReload.__nextly_reloadInFlight;
  if (running) {
    globalForReload.__nextly_reloadQueued = running
      // A failed reload must not swallow the edit that arrived during it: the
      // next config is read either way, and this caller sees its own outcome.
      .catch(() => undefined)
      .then(() => {
        delete globalForReload.__nextly_reloadQueued;
        return startReload(opts);
      });
    return globalForReload.__nextly_reloadQueued;
  }

  return startReload(opts);
}

function startReload(opts?: ReloadOptions): Promise<ReloadOutcome> {
  const started = runReload(opts).finally(() => {
    delete globalForReload.__nextly_reloadInFlight;
  });
  globalForReload.__nextly_reloadInFlight = started;
  return started;
}

/**
 * Run a reload with a field-group storage migration excluded throughout.
 *
 * `next dev` routes config edits here rather than through the CLI watcher, so
 * this is the schema-applying path most users are on: it builds field-group
 * diffs, applies DDL, and its pre-cleanup issues UPDATE and DELETE.
 * Mid-migration that work reads a database where some tables carry pre-rename
 * names and some post-rename, with the registry pointers moving one step at a
 * time.
 *
 * The exclusion is *held* rather than sampled, because a migration starting
 * between a check and the apply leaves exactly the same window open. Holding is
 * safe here specifically because reloads are already serialized in this process
 * — `reloadNextlyConfig` keeps one in flight and queues the next — so taking
 * the lock cannot make a concurrent edit lose its turn.
 *
 * A refusal abandons the reload rather than throwing: the previous config stays
 * in place, whereas an exception escaping here reaches the dev server and turns
 * every later request into a 500.
 */
async function runReload(opts?: ReloadOptions): Promise<ReloadOutcome> {
  const resolveService = (name: string): unknown =>
    opts?.resolver ? opts.resolver(name) : defaultResolver(name);

  // Production never takes the development push: a reload applies the configuration straight to
  // the database, without a migration. Asked before the lock and before the configuration is
  // read, so nothing is locked, created or written, and the running configuration stays in
  // place. Skipped with a warning rather than thrown, for the reason a refused lock is: an
  // exception escaping here turns every later request into a 500. Only `NODE_ENV=production`
  // counts, as for `db:sync`.
  if (process.env.NODE_ENV === "production") {
    const skipped =
      "[Nextly HMR] schema reload skipped: `NODE_ENV` is `production`, and a reload changes the database directly, without a migration. Nothing was changed. " +
      'Run `nextly migrate:create --name="<migration-name>"` where you develop, commit the migration, then run `nextly migrate` against this database.';
    try {
      ((await resolveService("logger")) as LoggerLike).warn(skipped);
    } catch {
      // No logger is registered yet; the refusal is still said once.
      consoleLogger.warn(skipped);
    }
    return "refused";
  }

  let adapter: AdapterLike | undefined;
  let logger: LoggerLike | undefined;
  try {
    logger = (await resolveService("logger")) as LoggerLike;
    adapter = (await resolveService("adapter")) as AdapterLike;
  } catch {
    // DI is not up yet. `applyReload` resolves again and abandons on its own,
    // so there is nothing to exclude against and nothing to report here.
  }
  if (!adapter) {
    await applyReload(opts);
    return "finished";
  }

  // Tells a refused exclusion apart from a failure inside the reload itself,
  // which must propagate exactly as it did before this wrapper existed.
  let reloadStarted = false;
  try {
    await withMigrationExcluded(
      {
        // `AdapterLike` is a narrow view of the registered adapter, which is a
        // `DrizzleAdapter` at runtime.
        adapter: adapter as unknown as DrizzleAdapter,
        logger: logger as unknown as Parameters<
          typeof withMigrationExcluded
        >[0]["logger"],
        label: "hmr reload",
        // This path applies DDL by design, so it may establish the lock table
        // rather than proceeding unprotected without one.
        mayCreateLock: true,
        // Kept, and it is a trade rather than an oversight. This runs only under `next dev`,
        // where Ctrl+C is how the server is stopped and a claim stranded behind a killed dev
        // process would refuse every later reload until an operator cleared it by hand. The
        // residual is a storage migration overlapping the tail of a reload, which takes someone
        // deliberately running one against a development database.
        releaseOnInterrupt: true,
      },
      () => {
        reloadStarted = true;
        return applyReload(opts);
      }
    );
    return "finished";
  } catch (error) {
    if (reloadStarted) throw error;
    // Logged apart on purpose: a refusal is routine and expected, while a check
    // that could not run at all would otherwise disable schema applies silently
    // and look like nothing happened.
    if (NextlyError.is(error)) {
      logger?.warn(
        `[Nextly HMR] schema reload skipped: ${describeError(error)}`
      );
      return "refused";
    }
    logger?.error(
      `[Nextly HMR] could not establish migration state, skipping schema reload: ${describeError(error)}`
    );
    // Nothing was applied, so a start's reload brought nothing in line.
    if (opts?.atStart === true) await markStartIncomplete();
    return "finished";
  }
}

/**
 * Apply one reload, with the plugin-defined kinds of signed-in person it
 * publishes held until it commits.
 *
 * Reading the new config publishes its kinds, and requests are served while
 * the reload runs, so without the hold a route could recognise a person
 * through a resolver from a config the reload then refuses. `commitReload`
 * installs the staged kinds; every other way out drops them here, which a
 * commit has already made a no-op.
 */
async function applyReload(opts?: ReloadOptions): Promise<void> {
  const { stagePrincipalKinds } = await import(
    "../plugins/principals/registry"
  );
  const principalKinds = stagePrincipalKinds();
  // The webhook event types the reloaded config declares, held the same way:
  // subscriptions are judged against them only once the reload lands.
  const { stageWebhookEventTypes } = await import(
    "../domains/webhooks/event-type-registry"
  );
  const webhookEventTypes = stageWebhookEventTypes();
  // The plugins' audit kinds and Activity log filters, held the same way: the
  // log files and finds rows by them only once the reload lands.
  const [{ stagePluginAuditKinds }, { stagePluginAuditFilters }] =
    await Promise.all([
      import("../domains/audit/plugin-audit-kinds"),
      import("../domains/audit/plugin-audit-filters"),
    ]);
  const auditKinds = stagePluginAuditKinds();
  const auditFilters = stagePluginAuditFilters();
  // The plugins' Inbox kinds, held the same way: items are recorded and read
  // by them only once the reload lands.
  const { stagePluginNoticeKinds } = await import(
    "../domains/notices/notice-kinds"
  );
  const noticeKinds = stagePluginNoticeKinds();
  // The plugins' emails to the site's owners, held the same way: sent and
  // listed in Settings by them only once the reload lands.
  const { stageSuperAdminEmails } = await import(
    "../plugins/validate-super-admin-emails"
  );
  const ownerEmails = stageSuperAdminEmails();
  let loaded = false;
  // What the configuration the reload read declares, for the report of the changes not yet in a
  // migration once the reload lands.
  let driftInputs: DriftInputs | undefined;
  let landed = false;
  try {
    await applyReloadHolding(
      {
        commit: () => {
          landed = true;
          principalKinds.commit();
          webhookEventTypes.commit();
          auditKinds.commit();
          auditFilters.commit();
          noticeKinds.commit();
          ownerEmails.commit();
        },
        configLoaded: read => {
          loaded = true;
          driftInputs = read;
        },
      },
      opts
    );
  } finally {
    principalKinds.abandon();
    webhookEventTypes.abandon();
    auditKinds.abandon();
    auditFilters.abandon();
    noticeKinds.abandon();
    ownerEmails.abandon();
  }
  // A start's reload that read a configuration and did not land left some of
  // it behind its declaration (an apply deferred or failed, a sync that
  // failed), which the start's own checks do not all see: a Single has no drift
  // check. So the start records nothing new. One that read no configuration
  // file applies nothing, landed or not: the start's configuration came from
  // its caller, and `registerServices` brought it in.
  if (opts?.atStart === true && loaded && !landed) {
    await markStartIncomplete();
  }
  // The changes not yet in a migration, reported once a reload has landed: at a development start
  // and after each save that applies. The gate is asked first and the report loaded only behind
  // it, so a production start loads none of it and reads no migration file. Started, not awaited:
  // the request that picked up a save, and `nextly migrate` elsewhere, never wait for it.
  if (landed && driftInputs !== undefined && driftReportAllowed()) {
    const { reportPendingChanges } = await import("./drift-block");
    void reportPendingChanges(driftInputs);
  }
}

/**
 * What a report of the changes not yet in a migration compares, from what the loader handed over:
 * the configuration, the file it came from, and the plugin extends it left for Schema Builder
 * entities, which the comparison materialises as `migrate:create` does. Undefined where the loader
 * handed no configuration over.
 */
function driftInputsOf(
  config: SanitizedNextlyConfig | undefined,
  from: LoadConfigResult | undefined
): DriftInputs | undefined {
  if (config === undefined) return undefined;
  return {
    config,
    configPath: from?.configPath,
    ...(from?.deferredExtends === undefined
      ? {}
      : { deferredExtends: from.deferredExtends }),
  };
}

/** Mark the development start incomplete (`boot-apply` loads this module the same way). */
async function markStartIncomplete(): Promise<void> {
  const bootApply = await import("./boot-apply");
  bootApply.markStartIncomplete();
}

/** What a reload tells its caller as it goes. */
interface ReloadProgress {
  /** The reload landed: what it staged becomes the process's own. */
  commit: () => void;
  /**
   * The configuration was read and accepted, with what a report of the changes not yet in a
   * migration compares: undefined where the loader handed no configuration over.
   */
  configLoaded: (read: DriftInputs | undefined) => void;
}

async function applyReloadHolding(
  principalKinds: ReloadProgress,
  opts?: ReloadOptions
): Promise<void> {
  const resolverArg = opts?.resolver;
  const resolve = (name: string): unknown =>
    resolverArg ? resolverArg(name) : defaultResolver(name);

  // Re-read disk. The config-loader has its own in-memory cache; we
  // explicitly clear it so we definitely pick up the just-saved file
  // even on hosts with coarse mtime resolution.
  // The whole load is wrapped in try/catch because users routinely save
  // nextly.config.ts mid-edit with syntax errors during dev. Without this
  // guard, the loader rejection bubbles through getNextly() and turns
  // every subsequent request into a 500.
  // The configuration as the loader handed it over, made the services' own once the reload lands.
  let loadedConfig: SanitizedNextlyConfig | undefined;
  // What the loader handed over, for a report of the changes not yet in a migration.
  let loadedFrom: LoadConfigResult | undefined;
  let newConfig:
    | {
        collections?: CollectionDef[];
        singles?: SingleDef[];
        fieldGroups?: ComponentDef[];
        webhookAuditEnabled?: boolean;
        /** The deprecated per-language storage setting: it chooses nothing, so a reload ignores it. */
        perLanguageStorage?: boolean;
        auditRetention?: ResolvedAuditRetentionConfig;
        localization?: { defaultLocale?: string };
        /**
         * The resolved plugin list. Needed to tell a plugin's contribution
         * apart from the app's own, since the loader folds contributed
         * collections and singles into the lists above.
         */
        plugins?: PluginDefinition[];
        /** Read for `db.schema` (app-level hooks) when recompiling below. */
        db?: unknown;
        /** Read for the site dashboard the component-map check holds the map to. */
        admin?: { dashboard?: unknown };
      }
    | undefined;
  /**
   * Undo steps for work a reload applies before it knows whether it will land,
   * registered as that work happens and run together on abandonment.
   */
  const reloadUndo: Array<() => void> = [];
  /**
   * Installs the field-level registry the newly read config describes.
   *
   * Set once that config has been read and collected, and called only from
   * `commitReload`. A reload abandoned before it is set, or one that never
   * commits, leaves the previous registry in force by never having replaced
   * it, so no rule from a refused config decides a write.
   */
  let commitFieldFunctions: (() => void) | undefined;
  /**
   * The workflows the reloaded config attaches, built and checked as it is
   * read, so a definition the reload must refuse refuses it before anything
   * lands, and published only at commit.
   */
  let stagedWorkflows: WorkflowJudgement | undefined;
  /**
   * Put the field-type registry and the config's hooks back when a reload does
   * not take effect.
   *
   * `loadConfig` swaps the process-global registry as it reads the new config,
   * but a reload can still be abandoned after that — DI not ready, the live
   * schema unreadable, a schema change deferred as unsafe. Those paths keep the
   * previous config and metadata, so leaving the new types installed would run
   * the abandoned reload's `validate`, storage mapping and `validateOptions`
   * against a schema that never changed.
   *
   * The config's hooks are applied on the same optimistic terms and come back
   * the same way. A save can carry a hook edit AND a schema change, and when the
   * schema change is refused the previous schema is what the database still has:
   * a handler written against a field that was renamed or added in the refused
   * edit would read something that is not there. Restoring them together is what
   * keeps the two from ever disagreeing about which config is in effect.
   *
   * Not called on the paths that simply had nothing to do: there the new config
   * IS the live one, and its types and handlers belong in place.
   *
   * Named for what it does rather than for the decision that reaches it: it
   * restores process-global state and returns, and it does not end the reload.
   * Every caller still has to return or throw on its own, and a name promising
   * otherwise reads like the abandonment is complete once it has run.
   */
  const undoOptimisticReloadWork = (): void => {
    for (const undo of reloadUndo) undo();
  };
  try {
    const { loadConfig, clearConfigCache } = await import(
      "../cli/utils/config-loader"
    );
    const { allFieldTypes, clearFieldTypes, registerFieldType } = await import(
      "../domains/schema/field-types/field-type-registry"
    );
    // `loadConfig` clears and repopulates the process-global field-type
    // registry, so a reload that is then rejected would leave the new
    // definitions installed under the retained config — writes would run the
    // refused reload's `validate` and storage mapping until the next good one.
    // The previous set is captured here and put back if anything below fails.
    const previousFieldTypes = allFieldTypes();
    reloadUndo.push(() => {
      clearFieldTypes();
      for (const fieldType of previousFieldTypes) {
        registerFieldType(fieldType);
      }
    });
    // The fold `loadConfig` runs publishes what each scope holds back from a
    // switched-off type, process-wide. A refused reload keeps the previous
    // configuration, so its held-back fields are put back with it, or the
    // next apply would plan dropping a column the running site still keeps.
    const previousWithheld = currentWithheldScopeFields();
    reloadUndo.push(() => publishWithheldScopeFields(previousWithheld));
    // Likewise which configured types each plugin's fields were added to.
    const previousExtended = currentConfiguredExtensions();
    reloadUndo.push(() => publishConfiguredExtensions(previousExtended));
    clearConfigCache();
    // A reload a save starts refuses a missing configuration file, keeping the one it has: a file
    // deleted or still being renamed is not a configuration that declares nothing. The start's
    // own reload keeps the default, as a site without one starts today.
    const result = await loadConfig({
      missing: opts?.atStart === true ? "defaults" : "refuse",
      // A running site: a problem in the Builder's definitions is warned of, not refused.
      builderDefinitions: "warn",
    });
    // A load that judged a definition file has said what is wrong in it; where there was none, what
    // the start held of its stored definitions is still to be said.
    if (opts?.atStart === true && result.judgedDefinitionFile === true) {
      dropHeldBuilderWarning();
    }
    loadedConfig = result.config;
    loadedFrom = result;
    // Watch exactly what this read: the config and every file it imported. Set
    // before the checks below, which may still refuse the edit; the fix for a
    // refusal is another save of one of these same files.
    const { watchLoadedConfig } = await import("../runtime/hmr-listener");
    watchLoadedConfig(result);
    // Judged against the components this reload defines, which the registry
    // does not hold yet, and the registry's for any other, such as one made
    // in the admin.
    // The Builder's own collections and Singles are judged with it, as a start judges them: a
    // workflow one names that this configuration no longer defines falls back, said here.
    stagedWorkflows = await judgeReloadedWorkflows(
      result.config,
      result.configPath ?? null
    );
    const definitionFile =
      (result.config.db as { uiSchemaFile?: string } | undefined)
        ?.uiSchemaFile ?? "ui-schema.json";
    for (const fallback of stagedWorkflows.fallbacks) {
      consoleLogger.warn(workflowFallbackWarning(fallback, definitionFile));
    }
    newConfig = (
      result as {
        config?: {
          collections?: CollectionDef[];
          singles?: SingleDef[];
          fieldGroups?: ComponentDef[];
          webhookAuditEnabled?: boolean;
          perLanguageStorage?: boolean;
          plugins?: PluginDefinition[];
          db?: unknown;
          admin?: { dashboard?: unknown };
        };
      }
    ).config;

    // The reload repopulates the field-type registry through `loadConfig` but
    // never goes back through `registerServices`, so the boot gate does not run
    // again. Editing a plugin field's options while the dev server is up would
    // otherwise materialize a declaration its own type rejects, and the app
    // would only refuse it on the next restart — long after the schema changed.
    const { assertPluginFieldDeclarations } = await import(
      "../shared/lib/assert-plugin-field-declarations"
    );
    assertPluginFieldDeclarations({
      collections: newConfig?.collections,
      singles: newConfig?.singles,
      fieldGroups: newConfig?.fieldGroups,
    });

    // The field-level registry holds the function-bearing half of the live
    // config: a field's `access` rules, its hooks, its `validate`, and a
    // `defaultValue` written as a function. None of it survives being stored,
    // so it is captured from the config object at boot and read from here on
    // every write and every read.
    //
    // A reload never goes back through `registerServices`, so that capture was
    // never refreshed. An edit to any of it kept running the version from
    // process start until the dev server was restarted, which is wrong in the
    // direction that matters most for an access rule: a rule TIGHTENED in the
    // config was not the one being enforced.
    //
    // Staged here and installed by `commitReload`, the same boundary the
    // config's hooks and the retention policies are published from. A reload
    // whose DDL succeeds and whose metadata sync then fails does not commit,
    // and a rule from a config the process refused must not be the one
    // deciding writes in the meantime.
    const { replaceFieldFunctions } = await import(
      "../shared/lib/field-level-registry"
    );
    const fieldFunctionSources = [
      ...(newConfig?.collections ?? []).map(entity => ({
        kind: "collection" as const,
        slug: (entity as { slug?: string }).slug ?? "",
        fields: (entity as { fields?: unknown[] }).fields ?? [],
      })),
      ...(newConfig?.singles ?? []).map(entity => ({
        kind: "single" as const,
        slug: (entity as { slug?: string }).slug ?? "",
        fields: (entity as { fields?: unknown[] }).fields ?? [],
      })),
      ...(newConfig?.fieldGroups ?? []).map(entity => ({
        kind: "fieldGroup" as const,
        slug: (entity as { slug?: string }).slug ?? "",
        fields: (entity as { fields?: unknown[] }).fields ?? [],
      })),
    ];
    commitFieldFunctions = () => replaceFieldFunctions(fieldFunctionSources);
  } catch (err) {
    // The registry was rebuilt from the config that just failed; put the
    // working set back so the retained config keeps the behavior it was
    // validated with.
    undoOptimisticReloadWork();
    // Says what failed and what to do about it, by the failure's own kind: a
    // syntax error, an import that cannot be found, or esbuild missing.
    const { describeConfigReloadFailure } = await import(
      "./config-reload-failure"
    );
    consoleLogger.warn(describeConfigReloadFailure(err));
    // The fix may be saved to a file the last good load never imported, such
    // as a collection file this edit added with an error in it. Watch the files
    // the broken config reaches as well, found without running it.
    const { watchScannedConfig } = await import("../runtime/hmr-listener");
    await watchScannedConfig();
    return;
  }
  // The loader returned without a config: the swap already happened inside it,
  // and nothing below will run, so the new types must not outlive the attempt.
  if (!newConfig) {
    undoOptimisticReloadWork();
    return;
  }
  principalKinds.configLoaded(driftInputsOf(loadedConfig, loadedFrom));

  // Republish the audit seam from the reloaded config, so toggling
  // `webhooks.audit` in nextly.config.ts takes effect on save without a restart.
  // `loadConfig()` returns a sanitized config, so the flag is the resolved flat
  // `webhookAuditEnabled`, not the raw `webhooks.audit` block. It is a single
  // process-global flag that reads no field tree, so — like a recording opt-out
  // — it is safe to apply immediately, before the schema diff is synced.
  setWebhookAuditEnabled(newConfig.webhookAuditEnabled ?? false);

  // Worked out here and applied only where the reload lands, by `commitReload`.
  // A hook edit changes no table, so the reload it triggers often finds no diff
  // and returns early -- which is why the commit has to sit on the no-change
  // paths as well as after a successful apply, not on the apply alone.
  const commitConfigHooks = stageConfigHooks(newConfig);
  // Collection db options (`idType`, `allowIdOnCreate`) are published once, at
  // commit, from the reloaded config — empty set included — and the set in
  // force when the reload started is put back when it does not land, so
  // nothing a refused reload did leaves its options live.
  const previousDbOptions = publishedCollectionDbOptions();
  reloadUndo.push(() => publishCollectionDbOptions(previousDbOptions));
  // The declared collections and Singles the write guard judges by, likewise:
  // published at commit, and the set in force put back when the reload does
  // not land, so a refused reload neither refuses nor allows a write.
  let previousDeclared: ReturnType<typeof publishDeclaredEntities>;
  let declaredPublished = false;
  reloadUndo.push(() => {
    if (declaredPublished) restoreDeclaredEntities(previousDeclared);
  });
  // Which collections the code closes to super-admin, likewise: published at
  // commit, so a mark saved under `next dev` holds without a restart, and the
  // marks in force when the reload started put back when it does not land.
  const previousClosedMarks = declaredClosedMarks();
  reloadUndo.push(() => declareClosedToSuperAdmin(previousClosedMarks));
  // The workflows in force when the reload started, put back if it does not
  // land, as the db options are.
  const previousWorkflows = currentWorkflowJudgement();
  reloadUndo.push(() => publishWorkflowJudgement(previousWorkflows));
  let committed = false;
  // Where a reload lands only in part: the entities that advanced take their new definitions, and
  // the rest keep theirs (`adoptCommittedEntities`). A reload that lands whole adopts every one in
  // `commitReload`.
  const adoptAdvancedEntities = (heldBack: EntitiesHeldBack): void => {
    if (loadedConfig !== undefined)
      adoptCommittedEntities(loadedConfig, heldBack);
  };
  const commitReload = async (): Promise<void> => {
    if (committed) return;
    committed = true;
    if (loadedConfig !== undefined) adoptCommittedEntities(loadedConfig);
    commitConfigHooks();
    // The kinds of signed-in person the reloaded config registers, installed
    // with the rest of the reload and not before (see `applyReload`).
    principalKinds.commit();
    commitFieldFunctions?.();
    // The plugins each plugin may reach through `ctx.db`, as the reloaded
    // config declares them; a context built at `init` reads them from here.
    // Only when the config carries a plugin list: an absent key says nothing
    // about which dependencies hold.
    if (Array.isArray(newConfig.plugins)) {
      publishPluginDependencies(newConfig.plugins);
      // The plugins the admin's component check compares its map against, as
      // the reloaded config declares them, so a plugin added or changed in
      // development is rewritten into the map without a restart. The site
      // dashboard with them, as the loader carries it after every setup().
      setAdminComponentPlugins(
        newConfig.plugins,
        newConfig.admin?.dashboard,
        // The loader's collections, which this function's own type reads only
        // in part: the check lists the views their `admin` names.
        newConfig.collections as readonly CollectionConfig[] | undefined
      );
    }
    publishCollectionDbOptions(
      buildCollectionSyncPayload(newConfig.collections ?? [], newConfig.plugins)
    );
    previousDeclared = publishDeclaredEntities(newConfig);
    declaredPublished = true;
    declareClosedToSuperAdmin(
      (newConfig.collections ?? []) as ReadonlyArray<{
        slug: string;
        closedToSuperAdmin?: boolean;
      }>
    );
    // Published here rather than when the file is read. A reload that is later
    // refused still parsed a valid config, and publishing early would leave a
    // policy the process explicitly rejected in force — deleting on windows
    // nothing accepted. The runners read the published value at run time, so
    // committing it here is what makes a saved change take effect.
    publishRetentionPolicies(newConfig);
    if (stagedWorkflows !== undefined) {
      adoptReloadedWorkflows(stagedWorkflows, loadedConfig);
      // Review state follows the workflows the reload landed, as a start's and a Builder save's
      // does: a workflow the reload removed ends its review cycles, so restoring it later revives
      // no approval (`followReloadedWorkflows`).
      await followReloadedWorkflows(previousWorkflows, stagedWorkflows);
    }
  };

  // databaseAdapter doubles as our DI-readiness probe. We don't need any
  // other service from DI in this path — the new gate gets prior-state
  // straight from the live DB via introspectLiveSnapshot, not from the
  // collection registry as the F1 preview gate did.
  let logger: LoggerLike | undefined;
  let adapter: AdapterLike | undefined;
  // F8 PR 5: pull the journal from DI so HMR-driven applies get
  // recorded alongside admin-UI applies. Optional — if DI hasn't
  // registered it (e.g. very early HMR), we fall back to the noop
  // and the apply still proceeds.
  let migrationJournal: MigrationJournal | undefined;
  try {
    logger = (await resolve("logger")) as LoggerLike;
    // The adapter is registered under the key "adapter" in
    // packages/nextly/src/di/register.ts. A stale "databaseAdapter"
    // key here used to silently throw, which the catch below swallowed,
    // so reloadNextlyConfig returned without doing anything. End result:
    // code-first HMR + boot-time auto-apply silently never fired,
    // and renames/drops in `nextly.config.ts` never propagated to the
    // DB until the user manually ran `nextly db:sync`.
    adapter = (await resolve("adapter")) as AdapterLike;
    migrationJournal = (await resolve("migrationJournal")) as
      | MigrationJournal
      | undefined;
  } catch {
    // DI not initialised yet (init-time race). Nothing to do.
    undoOptimisticReloadWork();
    return;
  }
  // Resolution can succeed and still hand back no adapter, which is the same
  // outcome as it throwing: nothing below runs, so the reload never lands.
  if (!adapter) {
    undoOptimisticReloadWork();
    return;
  }

  // The reloaded configuration's new addresses, judged as a start judges them and before this
  // reload changes anything: a collection, Single or field group added while `next dev` runs is a
  // new address like one added before a start. A refused reload keeps the previous configuration.
  // `AdapterLike` is a narrow view of the registered adapter, which is a `DrizzleAdapter` at runtime.
  // The registry's collections, read once for the whole reload: whether a collection was handed to
  // the Schema Builder is answered from these rows alone, by the checks below, the desired schema's
  // filter and the merge, and the passes that read the configuration's entities themselves. Two
  // reads could disagree, and a read that failed for one would leave a handed-over collection
  // ignored by some of them and not others. A registry that cannot be resolved or read rejects it,
  // which leaves every entry in and which the merge below reports as before.
  const registeredCollections = Promise.resolve()
    .then(() => resolve("collectionRegistryService"))
    .then(resolved => {
      const registry = resolved as CollectionRegistrySurface | undefined;
      return typeof registry?.getAllCollections === "function"
        ? registry.getAllCollections()
        : [];
    });
  // The configuration as code still owns it: a collection a demote handed to the Schema Builder
  // left out (`configTheCodeOwns`). For the checks of new addresses and sibling fields below, and
  // for the passes that read the configuration's entities themselves (the translations tables
  // and the fields leaving translation): a handed-over entry refuses nothing, and its `localized`
  // setting provisions, restores or moves nothing the Builder's collection keeps.
  const ownedConfig = configTheCodeOwns(
    newConfig,
    await registeredCollections.catch(() => [])
  );

  const liveAdapter = adapter as unknown as DrizzleAdapter;
  let refusedAddresses: Awaited<ReturnType<typeof refusedConfiguredAddresses>>;
  // The reloaded configuration's new pairs of sibling fields, judged as a start judges them.
  let refusedSiblings: Awaited<
    ReturnType<typeof refusedConfiguredSiblingFields>
  >;
  try {
    const registered = await loadBuilderEntities(liveAdapter);
    // A collection a demote handed to the Schema Builder is judged by its record alone: its code
    // entry, which this reload's apply ignores, refuses nothing (`ownedConfig`).
    const reloaded = {
      collections: (ownedConfig.collections ?? []).filter(hasSlug),
      singles: (newConfig.singles ?? []).filter(hasSlug),
      fieldGroups: (newConfig.fieldGroups ?? []).filter(hasSlug),
    };
    refusedAddresses = await refusedConfiguredAddresses(
      reloaded,
      registered,
      table => liveAdapter.tableExists(table)
    );
    refusedSiblings = await refusedConfiguredSiblingFields(
      reloaded,
      registered,
      table => liveAdapter.tableExists(table)
    );
  } catch (err) {
    // A check that could not read the database cannot pass the reload: it gives up the way
    // every refused reload does, putting back what it installed optimistically.
    const msg = err instanceof Error ? err.message : String(err);
    logger?.error(
      `[Nextly HMR] Could not check the configuration's addresses: ${msg}. Keeping the previously-loaded config.`
    );
    undoOptimisticReloadWork();
    return;
  }
  if (refusedAddresses.length > 0 || refusedSiblings.length > 0) {
    for (const { refusal } of refusedAddresses) {
      logger?.error(
        `[Nextly HMR] ${refusal.code}: ${refusal.message}. Keeping the previously-loaded config.`
      );
    }
    for (const { entity, clash } of refusedSiblings) {
      logger?.error(
        `[Nextly HMR] FIELD_NAME_DUPLICATE: ${siblingClashMessage(entity, clash)} Keeping the previously-loaded config.`
      );
    }
    undoOptimisticReloadWork();
    return;
  }

  // Evict removed singles from the live default snapshot up front, before any
  // return/abort below, so a single dropped from the config can never
  // auto-create from its stale function defaults even if this reload later
  // aborts (introspection failure, deferred/failed apply) before the
  // metadata-sync `setCodeFirstSingles` runs.
  await pruneRemovedSingleDefaults(resolve, newConfig.singles ?? []);

  // dialect is an abstract readonly property on DrizzleAdapter, not a
  // method (a previous iteration mistakenly called .getDialect() which
  // would crash at runtime).
  const dialect = adapter.dialect;
  const db = adapter.getDrizzle();

  // Recompile the extension schema from the reloaded config, BEFORE anything
  // diffs or registers tables. Boot compiles it once, and a reload that
  // re-registered the boot-time schema never saw an edit to `db.schema.extend`
  // or to a local plugin's tables: the push pipeline keys its cache on the
  // compiled fingerprint, which did not move, so the change applied only after
  // a restart. The loader already ran the `setup` transformers, so
  // `newConfig.plugins` is the effective list, as it is at boot.
  //
  // Published optimistically like the field types above, and put back by the
  // same undo when the reload does not land: a refused reload keeps the
  // previous config, and its tables are what the database still has.
  const previousExtensionSchema = getActiveExtensionSchema(dialect);
  // The plugins the previous configuration lists, published with its schema, put back with it.
  const previousConfiguredPlugins = getActiveConfiguredPlugins();
  reloadUndo.push(() => {
    setActiveConfiguredPlugins(previousConfiguredPlugins);
    if (previousExtensionSchema) {
      setActiveExtensionSchema(dialect, previousExtensionSchema);
    } else {
      clearActiveExtensionSchema();
    }
  });
  let extensionSchemaChanged: boolean;
  try {
    // Each field group under the table it is stored in, so a contribution to a group stays on
    // that table: `fg_<slug>` on a site whose field-group storage was migrated. An unreadable
    // registry refuses the reload, as an unreadable one refuses the start.
    const { declaredFieldGroupStorage } = await import(
      "../domains/field-groups/services/field-group-stored-tables"
    );
    const fieldGroups = await declaredFieldGroupStorage(
      adapter,
      newConfig.fieldGroups
    );
    const reloadedExtensionSchema = await compileAndPublishExtensionSchema({
      ...(fieldGroups === undefined
        ? {}
        : {
            fieldGroupTables: fieldGroups.tables,
            fieldGroupTypeColumns: fieldGroups.typeColumns,
          }),
      dialect,
      plugins: newConfig.plugins ?? [],
      // A collection handed to the Schema Builder as its record has it, from the rows this reload
      // judges everything else by: a hook on its table is judged by the columns the table keeps.
      config: configWithRecordedHandOvers(
        newConfig,
        await registeredCollections.catch(() => [])
      ),
      // The connected server's limits: a reload that declares a check the
      // server will not enforce is refused here, before the push that would
      // apply it.
      server: adapter.getCapabilities(),
      logger: {
        warn: m => logger?.warn(m),
      },
    });
    // A plugin whose prefix moved since its tables were recorded is refused
    // here, as at boot, before the push would create its tables again under
    // the new names; the catch below keeps the previous config.
    const { assertPluginPrefixesKeptIn } = await import(
      "../domains/schema/ownership/plugin-prefix-check"
    );
    await assertPluginPrefixesKeptIn({
      prefixes: reloadedExtensionSchema?.pluginPrefixes,
      db,
      dialect,
      adapter,
    });
    // Compared on the fingerprint of what was compiled, the key the pipeline
    // itself caches on, so "changed" here and "changed" there are one answer.
    extensionSchemaChanged =
      (previousExtensionSchema?.fingerprint ?? null) !==
      (reloadedExtensionSchema?.fingerprint ?? null);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger?.error(
      `[Nextly HMR] Could not apply the extension schema: ${msg}. ` +
        `Keeping the previously-loaded config.`
    );
    undoOptimisticReloadWork();
    return;
  }

  // Normalize collections to (slug, tableName, fields, status) tuples. Drop
  // entries without a slug — they can't be addressed. `status` propagates so
  // the diff knows whether to expect/inject the status system column.
  const targets: Array<{
    slug: string;
    tableName: string;
    fields: MinimalField[];
    status?: boolean;
    localized?: boolean;
    indexes?: DesiredCollection["indexes"];
  }> = [];
  // A collection a demote handed to the Schema Builder, while its entry is still in the
  // configuration, is built from the Builder's registry row (merged in below), not from that entry.
  // A registry that cannot be read leaves every entry in: the merge below reports it and falls back
  // to the configuration alone, as before.
  const configuredCollections = withoutHandedToBuilder(
    newConfig.collections ?? [],
    await registeredCollections.catch(() => []),
    pluginCollectionSources(newConfig.plugins ?? [])
  );
  for (const c of configuredCollections) {
    if (!c.slug) continue;
    targets.push({
      slug: c.slug,
      tableName: c.tableName ?? resolveCollectionTableName(c.slug, c.dbName),
      fields: (c.fields ?? []) as MinimalField[],
      status: c.status === true,
      // i18n: propagate the localized flag so the HMR diff omits translatable
      // columns from the main table and the runtime schema is regenerated with
      // the companion split.
      localized: c.localized === true,
      // The compound indexes the collection declares. Without them a reload
      // that only adds one finds nothing to apply, and the apply plans a drop
      // of one a migration already created.
      ...(c.indexes !== undefined ? { indexes: c.indexes } : {}),
    });
  }

  // Normalize singles. Table name follows single_<slug> convention.
  const singleTargets: Array<{
    slug: string;
    tableName: string;
    fields: MinimalField[];
    status?: boolean;
    localized?: boolean;
  }> = [];
  for (const s of newConfig.singles ?? []) {
    if (!s.slug) continue;
    const { resolveSingleTableName } = await import(
      "../domains/singles/services/resolve-single-table-name"
    );
    singleTargets.push({
      slug: s.slug,
      tableName: resolveSingleTableName({ slug: s.slug, dbName: s.dbName }),
      fields: (s.fields ?? []) as MinimalField[],
      status: s.status === true,
      // i18n: carry `localized` so the HMR diff omits translatable columns from the
      // single's main table and registers its companion, mirroring the collection path.
      localized: (s as { localized?: boolean }).localized === true,
    });
  }

  // Normalize components. Every name resolves canonically to
  // comp_<slug_with_underscores>.
  const componentTargets: Array<{
    slug: string;
    tableName: string;
    fields: MinimalField[];
    localized?: boolean;
  }> = [];
  // 🔴 The STORED physical name wins over the one derived from the slug, and
  // that decision is made ONCE for the whole reload — see the plan module.
  const fieldGroupPlan = await planFieldGroupReload(
    adapter,
    newConfig.fieldGroups ?? []
  );
  componentTargets.push(...fieldGroupPlan.targets);
  /** Field groups left out of this reload because their storage is unknown. */
  const skippedComponentSlugs = fieldGroupPlan.skipped;
  /** The same resolution, keyed for the companion provisioning below. */
  const fieldGroupTables = new Map(
    fieldGroupPlan.targets.map(target => [target.slug, target.tableName])
  );
  if (!fieldGroupPlan.usable) {
    logger?.warn(
      "[Nextly HMR] Could not read stored field-group table names" +
        (fieldGroupPlan.reason ? `: ${fieldGroupPlan.reason}` : "") +
        ". Deferring the field-group apply to the next reload."
    );
  }

  // 🔴 Checked BEFORE the empty-target branch below. `loadConfig` has already
  // replaced the process-global field-type registry, so returning without
  // restoring it leaves the deferred config's validators and storage mappings
  // live against a schema this reload chose not to touch. The empty-target
  // branch is for a config that genuinely declares nothing; a config whose
  // entities were all SKIPPED is a different state and must unwind.
  if (
    skippedComponentSlugs.size > 0 &&
    componentTargets.length === 0 &&
    targets.length === 0 &&
    singleTargets.length === 0
  ) {
    // Only when NOTHING survives. A field-group deferral is not a reason to
    // strand a collection or single whose storage this reload can address
    // perfectly well — the registry read that failed says nothing about them.
    logger?.warn(
      "[Nextly HMR] Every target was deferred; abandoning this reload."
    );
    undoOptimisticReloadWork();
    return;
  }

  // At a development start, a configuration whose every entity is unchanged
  // since the last start brought it in line has nothing for this reload to
  // compare: the start's own checks covered it. Landed as the empty case below
  // lands, without reading any table. Compared in full otherwise, never per
  // entity: the apply hands drizzle-kit the whole managed set, and a table left
  // out of it reads as one to drop.
  // Loaded here: the start's apply loads this module the same way.
  const { unchangedSinceLastStart } = await import("./boot-apply");
  if (
    opts?.atStart === true &&
    !extensionSchemaChanged &&
    targets.every(t => unchangedSinceLastStart("collection", t.slug)) &&
    singleTargets.every(t => unchangedSinceLastStart("single", t.slug)) &&
    componentTargets.every(t => unchangedSinceLastStart("fieldGroup", t.slug))
  ) {
    republishRecordingPolicies(newConfig, { collections: true, singles: true });
    await commitReload();
    return;
  }

  if (
    targets.length === 0 &&
    singleTargets.length === 0 &&
    componentTargets.length === 0 &&
    // An app with no code-first entities can still have plugin tables that
    // changed. Those reach the database only through the pipeline apply
    // below, so this shortcut is for a reload with nothing to apply at all.
    !extensionSchemaChanged
  ) {
    // Nothing managed remains, but a reload that removed the LAST code-first
    // collection/single still has to reconcile the recording policy before
    // bailing: the removed entity's DB table can stay writable, so a lingering
    // `webhooks: false` opt-out would silently suppress its events until
    // restart. Prune both code-first namespaces against the now-empty config
    // (present sets are empty, so every code-sourced opt-out is dropped;
    // plugin decisions are preserved). No metadata to sync here, so this is the
    // only reconciliation the empty-target path needs.
    republishRecordingPolicies(newConfig, { collections: true, singles: true });
    // The live default snapshot was already pruned to the (now empty) present
    // set above, so a removed single's stale defaults are gone by here.
    //
    // Nothing was managed, so there is no schema change to wait for and the new
    // config IS the live one -- this is a landing, and its hooks belong in
    // place.
    await commitReload();
    return;
  }

  // Apply recording OPT-OUTS now, before introspection and the schema apply.
  // Turning recording off builds no payload and reads no field tree, so an
  // opt-out is always safe to honor immediately — and every path from here can
  // still bail early (introspection throwing, an unsafe diff deferring, the
  // apply failing), each of which consumes the reload event. Publishing opt-outs
  // up front means a reload that sets `webhooks: false` stops recording even when
  // one of those later steps aborts; opt-INs (and pruning) still wait for a
  // successful field-tree sync, applied by the per-scope republishes below.
  republishRecordingPolicies(newConfig, { collections: false, singles: false });

  // Extracted once so the same list is passed to introspectLiveSnapshot
  // AND registered in the live-snapshot cache for the pipeline to reuse.
  const managedTableNames = [
    ...targets.map(t => t.tableName),
    ...singleTargets.map(t => t.tableName),
    ...componentTargets.map(t => t.tableName),
  ];

  // Cache is meant to dedupe within a single logical apply boundary only —
  // wipe any stale entry from a previous apply before we start this one.
  clearLiveSnapshots();

  // Fields this reload makes shared on an entity that stays translated, recorded translated before
  // it (`prepareFieldsLeavingOnReload`). Found before the per-entity gate below, which judges their
  // entities with the Required and Unique settings held back, the shape the apply pushes first, so a
  // move an earlier reload stopped after adding the main column is finished rather than deferred.
  // Read with the live schema below, so a read that fails abandons the reload as that one does.
  const {
    prepareFieldsLeavingOnReload,
    stoppedBeforeApply,
    heldFields,
    withLeavingSettingsHeld,
    moveFieldsLeavingOnReload,
    translationStaysOn,
  } = await import("../domains/i18n/runtime/fields-leaving-on-reload");
  let leaving: Awaited<ReturnType<typeof prepareFieldsLeavingOnReload>>;

  // ONE batched introspect for every managed table the config knows about
  // (collections + singles). If the call fails, abort the reload entirely —
  // it's a connection-level failure, not a per-table problem.
  let liveSnapshot: NextlySchemaSnapshot;
  // 🔴 Both probes run HERE, before the apply, and both abort it on failure.
  //
  // The identifier rules are read alongside the snapshot rather than where they
  // are used, because where they are used is *after* the DDL has committed —
  // inside a block whose catch is documented "non-fatal" and skips every runtime
  // schema refresh. A transient failure there would leave the registry metadata
  // synchronized and this process still holding the pre-change Drizzle
  // descriptors, so component reads and writes would address columns that no
  // longer exist until another reload or a restart. Failing before anything
  // commits is the only version of that failure a reload can recover from.
  //
  // Free on Postgres and SQLite, where the rules follow from the dialect alone;
  // only MySQL issues a query, and only MySQL can fail here.
  let identifierCase: IdentifierCaseRules;
  try {
    liveSnapshot = await introspectLiveSnapshot(db, dialect, managedTableNames);
    identifierCase = await readIdentifierCaseRules(adapter);
    leaving = await prepareFieldsLeavingOnReload(
      adapter as unknown as DrizzleAdapter,
      ownedConfig,
      fieldGroupTables,
      message => logger?.error(message)
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger?.error(
      `[Nextly HMR] Could not introspect live schema: ${msg}. ` +
        `No code-first schema changes were applied this cycle.`
    );
    undoOptimisticReloadWork();
    return;
  }

  // Register so PushSchemaPipeline.apply can skip its own introspect call
  // within this apply boundary. See setLiveSnapshot for the contract.
  setLiveSnapshot(managedTableNames, liveSnapshot);
  const liveByTable = new Map<string, TableSpec>();
  for (const t of liveSnapshot.tables) liveByTable.set(t.name, t);

  // Per-collection diff + safety classification. Replaces the F1 preview
  // gate. Pure-additive collections + collections whose drop+add pairs
  // can be fully covered by rename candidates flow through to the
  // pipeline. Everything else gets logged + skipped.
  // Track whether any entity actually needs DDL. We still populate every
  // desired* map unconditionally so that drizzle-kit's pushSchema sees the
  // full set of managed tables. Without this, unchanged tables that already
  // exist in the live DB are absent from the desired schema we hand to
  // drizzle-kit, which treats them as "dropped" and offers to rename them
  // into the new (e.g. single_*) tables — the false-positive rename prompt
  // the user sees on a first-install where collections are synced before
  // singles.

  // An extension-only edit produces no entity diff, so it starts the reload
  // off as a change: the pipeline apply below is what merges the recompiled
  // extension tables into the desired schema and creates or alters them. So does
  // a field leaving translation whose main column an earlier reload added
  // before it stopped: the move below is what finishes it.
  let hasChanges = startsAsChange(extensionSchemaChanged, leaving.entries);
  // A plugin's field held back from a type switched off keeps its column
  // while the database has it, as the apply keeps it: judged here the same
  // way, so this gate and the apply see the same table (`kept-scope-fields.ts`).
  const liveColumns = columnsByTable(liveSnapshot, dialect);
  const keptFor = (
    kind: "collection" | "single",
    entry: DesiredCollection | DesiredSingle
  ) => keptScopeFields(kind, entry, liveColumns);
  // The rows a development start held, once this reload takes them (`recordRegistryHistory`), so a
  // refused apply can hold them again.
  const held: { atStart?: RecordedAtStart } = {};
  // True when a real schema diff existed but was NOT applied this cycle (an
  // unsafe change needing review, or a diff that threw). In that state the
  // registry's `fields` would disagree with the physical table, so the no-DDL
  // metadata-only sync below must be skipped rather than persist unmigrated
  // schema metadata; it retries on the next clean reload or restart.
  let deferredSchemaChange = skippedComponentSlugs.size > 0;
  // Which entities were deferred, as `<kind>:<slug>`. The flag above answers "may the
  // metadata-only sync run at all"; this answers "may THIS entity be provisioned", which is a
  // per-entity question — see `ensureLocalizedCompanionsForReload`.
  const deferredEntities = new Set<string>(
    // `fieldGroup:` — the prefix every other producer and consumer of this set
    // uses. A deferral recorded under a different key is not a deferral: the
    // localization helper checks membership and would carry on deriving the
    // obsolete name for an entity this reload deliberately skipped.
    [...skippedComponentSlugs].map(slug => `fieldGroup:${slug}`)
  );

  // Each entity whose diff the reload applies, as `<kind>:<slug>`, and those whose diff changes a
  // column's type, which are judged once every entity carries its recorded fields
  // (`typeChangesHeldBack`, below).
  const startedAsChange = hasChanges;
  const changedEntities = new Set<string>();
  const typeChanged: TypeChangedEntity[] = [];

  const desiredCollections: Record<string, DesiredCollection> = {};
  for (const target of targets) {
    // Always register the entry so drizzle-kit's schema stays complete.
    const entry: DesiredCollection = {
      slug: target.slug,
      tableName: target.tableName,
      fields: target.fields as DesiredCollection["fields"],
      status: target.status === true,
      // i18n: carry `localized` on the desired entry so the runtime-schema
      // regeneration below omits translatable columns and registers a companion.
      localized: target.localized === true,
      ...(target.indexes !== undefined ? { indexes: target.indexes } : {}),
    };
    try {
      const live = liveByTable.has(target.tableName)
        ? { tables: [liveByTable.get(target.tableName)!] }
        : { tables: [] };
      // Built from the entry itself, by the builder the apply uses, so this
      // gate asks about exactly the table the apply will push. An entry
      // states no `builderOwned`, which reads as code-first: these branches
      // apply a CONFIG edit, so the table is the pipeline's.
      const desiredTable = desiredCollectionTable(
        {
          ...entry,
          fields: heldFields(leaving.entries, "collection", target.slug, [
            ...entry.fields,
            ...keptFor("collection", entry),
          ]),
        },
        dialect
      );
      const operations = diffSnapshots(live, { tables: [desiredTable] });

      if (operations.length === 0) {
        desiredCollections[target.slug] = entry;
        continue;
      }

      const classification = classifyForCodeFirst(operations, dialect);
      if (!classification.safe) {
        logger?.warn(
          `[Nextly HMR] Code-first change for '${target.slug}' needs review ` +
            `(${classification.reason}). Auto-apply skipped to prevent ` +
            `data loss without explicit resolutions. Use the admin Schema ` +
            `Builder to confirm with resolutions, or revert the config edit.`
        );
        deferredSchemaChange = true;
        deferredEntities.add(`collection:${target.slug}`);
        desiredCollections[target.slug] = entry;
        continue;
      }
      hasChanges = true;
      changedEntities.add(`collection:${target.slug}`);
      typeChanged.push({
        kind: "collection",
        slug: target.slug,
        table: desiredTable,
        operations,
      });
      desiredCollections[target.slug] = entry;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger?.warn(
        `[Nextly HMR] Skipping '${target.slug}' due to error during diff: ${msg}`
      );
      deferredSchemaChange = true;
      deferredEntities.add(`collection:${target.slug}`);
    }
  }

  // Per-single diff + safety classification — mirrors the collections loop.
  const desiredSingles: Record<string, DesiredSingle> = {};
  for (const target of singleTargets) {
    const entry: DesiredSingle = {
      slug: target.slug,
      tableName: target.tableName,
      fields: target.fields as DesiredSingle["fields"],
      status: target.status === true,
      localized: target.localized === true,
    };
    try {
      const live = liveByTable.has(target.tableName)
        ? { tables: [liveByTable.get(target.tableName)!] }
        : { tables: [] };
      const desiredTable = buildDesiredTableFromFields(
        target.tableName,
        heldFields(leaving.entries, "single", target.slug, [
          ...target.fields,
          ...keptFor("single", entry),
        ]),
        dialect,
        {
          // These branches apply a CONFIG edit, so the table is the pipeline's.
          builtBy: "codeFirst" as const,
          hasStatus: target.status === true,
          localized: storesPerLanguage(target),
        }
      );
      const operations = diffSnapshots(live, { tables: [desiredTable] });

      if (operations.length === 0) {
        desiredSingles[target.slug] = entry;
        continue;
      }

      const classification = classifyForCodeFirst(operations, dialect);
      if (!classification.safe) {
        logger?.warn(
          `[Nextly HMR] Code-first change for single '${target.slug}' needs review ` +
            `(${classification.reason}). Auto-apply skipped. Use the admin Schema ` +
            `Builder to confirm with resolutions, or revert the config edit.`
        );
        deferredSchemaChange = true;
        deferredEntities.add(`single:${target.slug}`);
        desiredSingles[target.slug] = entry;
        continue;
      }
      hasChanges = true;
      changedEntities.add(`single:${target.slug}`);
      typeChanged.push({
        kind: "single",
        slug: target.slug,
        table: desiredTable,
        operations,
      });
      desiredSingles[target.slug] = entry;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger?.warn(
        `[Nextly HMR] Skipping single '${target.slug}' due to error during diff: ${msg}`
      );
      deferredSchemaChange = true;
      deferredEntities.add(`single:${target.slug}`);
    }
  }

  // Per-component diff + safety classification — mirrors the singles loop.
  const desiredComponents: Record<string, DesiredFieldGroup> = {};
  for (const target of componentTargets) {
    const entry: DesiredFieldGroup = {
      slug: target.slug,
      tableName: target.tableName,
      fields: target.fields as DesiredFieldGroup["fields"],
      localized: target.localized === true,
    };
    try {
      const live = liveByTable.has(target.tableName)
        ? { tables: [liveByTable.get(target.tableName)!] }
        : { tables: [] };
      // A field group's table as the apply builds it (`buildDesiredSnapshot`): its system columns,
      // its timestamps as the field-group creator types them, and the discriminator the live
      // table carries. Built as a collection's, the judgement saw a type change that is not there
      // (MySQL's `datetime` timestamps read as `timestamp`) and deferred every edit to the group.
      const desiredTable = buildDesiredTableFromComponentFields(
        target.tableName,
        heldFields(leaving.entries, "fieldGroup", target.slug, target.fields),
        dialect,
        {
          builtBy: "codeFirst" as const,
          localized: storesPerLanguage(target),
          typeColumn: chooseTypeColumns(
            live.tables.map(table => ({
              table: table.name,
              columns: table.columns.map(column => column.name),
            })),
            [target.tableName],
            identifierCase
          ).get(target.tableName),
        }
      );
      const operations = diffSnapshots(live, { tables: [desiredTable] });

      if (operations.length === 0) {
        desiredComponents[target.slug] = entry;
        continue;
      }

      const classification = classifyForCodeFirst(operations, dialect);
      if (!classification.safe) {
        logger?.warn(
          `[Nextly HMR] Code-first change for component '${target.slug}' needs review ` +
            `(${classification.reason}). Auto-apply skipped. Use the admin Schema ` +
            `Builder to confirm with resolutions, or revert the config edit.`
        );
        deferredSchemaChange = true;
        deferredEntities.add(`fieldGroup:${target.slug}`);
        desiredComponents[target.slug] = entry;
        continue;
      }
      hasChanges = true;
      changedEntities.add(`fieldGroup:${target.slug}`);
      typeChanged.push({
        kind: "fieldGroup",
        slug: target.slug,
        table: desiredTable,
        operations,
      });
      desiredComponents[target.slug] = entry;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger?.warn(
        `[Nextly HMR] Skipping component '${target.slug}' due to error during diff: ${msg}`
      );
      deferredSchemaChange = true;
      deferredEntities.add(`fieldGroup:${target.slug}`);
    }
  }

  // What each code-first entity's registry row records from before this apply
  // (`recordRegistryHistory`), so a relation switched between storage shapes is planned from it.
  held.atStart = await recordRegistryHistory({
    collections: desiredCollections,
    singles: desiredSingles,
    components: desiredComponents,
    resolve,
    adapter,
  });

  // Each field type change, judged now that every code-first entity carries its recorded fields,
  // by the judge db:sync asks (`typeChangesHeldBack`). An entity whose change is blocked, would
  // clear a value no consent naming its column covers, or has no conversion Nextly runs is held
  // back whole, as a change needing review is: deferred, so its translations table's work waits
  // too, and left out of the apply, so nothing of it changes while every other entity's change
  // still applies. A judgement that cannot read the rows (a lost connection) applies nothing this
  // cycle, as an introspection that fails does.
  let heldBack: Awaited<ReturnType<typeof typeChangesHeldBack>>;
  try {
    heldBack = await typeChangesHeldBack({
      db,
      dialect,
      live: liveSnapshot,
      schema: {
        collections: desiredCollections,
        singles: desiredSingles,
        components: desiredComponents,
      },
      entities: typeChanged,
      env: process.env,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger?.error(
      `[Nextly HMR] Could not judge the type changes against the stored values: ${msg}. ` +
        `No code-first schema changes were applied this cycle.`
    );
    undoOptimisticReloadWork();
    return;
  }
  // A field that looks moved into or out of a group is held back too, whatever the consent: the
  // push would delete its values or leave them where nothing reads them, and only migrate:create
  // asks whether it is a move (`movesHeldBack`). Its reasons join any the entity's type change has.
  heldBack = withMovesHeldBack(
    heldBack,
    movesHeldBack([
      ...reloadedEntities("collection", desiredCollections),
      ...reloadedEntities("single", desiredSingles),
      ...reloadedEntities("fieldGroup", desiredComponents),
    ])
  );
  for (const { kind, slug, reasons } of heldBack) {
    logger?.warn(
      `[Nextly HMR] Code-first change for ${KIND_NOUN[kind]}'${slug}' was not applied: ${reasons.join(" ")}`
    );
    deferredSchemaChange = true;
    deferredEntities.add(`${kind}:${slug}`);
  }
  const heldWhole = new Set(
    heldBack.map(({ kind, slug }) => `${kind}:${slug}`)
  );
  // A development start synced the registry from the configuration before this reload, so a held
  // entity's row already records its new fields: written back to the fields the start found, so
  // the next start or reload judges the same change again over the same values.
  if (heldWhole.size > 0 && held.atStart !== undefined) {
    // Fail closed: a row not written back would record the new fields, and the next start would
    // then find no change to judge. The reload applies nothing, and keeps what the start found for
    // the next reload to judge from.
    const unrestored = await restoreHeldRows(
      heldWhole,
      held.atStart,
      newConfig,
      resolve
    );
    if (unrestored.length > 0) {
      logger?.error(
        `[Nextly HMR] Could not keep the registry row of ${unrestored.join(", ")} as the start found it, ` +
          `so its held type change could not be judged again: no code-first schema changes were ` +
          `applied this cycle. Until the row is written back (a later reload in this process ` +
          `retries it), revert the field's type in the configuration before the next start.`
      );
      holdRecordedAtStart(held.atStart);
      undoOptimisticReloadWork();
      return;
    }
  }
  // Held whole: left out of the apply, which then never names its tables, so nothing of it changes
  // (the drop guard keeps a table outside the desired schema as it is), and out of the registry
  // syncs after it, so its row keeps recording it as it was and the next reload judges the same
  // change again.
  const leaveOutHeld = () => {
    for (const key of heldWhole) {
      const [kind, slug] = key.split(":") as [
        TypeChangedEntity["kind"],
        string,
      ];
      delete (
        kind === "collection"
          ? desiredCollections
          : kind === "single"
            ? desiredSingles
            : desiredComponents
      )[slug];
    }
  };
  const notHeld =
    (kind: TypeChangedEntity["kind"]) =>
    (entity: { slug?: unknown }): boolean =>
      !heldWhole.has(`${kind}:${String(entity.slug)}`);
  leaveOutHeld();
  // The reload has a change to apply only where an entity it does not hold back has one.
  if (heldBack.length > 0) {
    hasChanges =
      startedAsChange ||
      [...changedEntities].some(key => !deferredEntities.has(key));
  }

  // A type switched off or on for a plugin's scope since its runtime tables
  // were built: in the configuration or made in the Schema Builder, whose
  // entities join the apply below. Its kept column may need relaxing, and its
  // tables building again, which no column diff above shows.
  const heldBackChanged = heldBackChanges();
  if (heldBackChanged.length > 0) hasChanges = true;

  // A relation switched between storage shapes is a change to apply even where the gate above
  // saw none: SQLite keeps every shape as text, and a translated relation's column is on its
  // companion, which the gate does not diff.
  if (
    hasRelationSwitches({
      collections: desiredCollections,
      singles: desiredSingles,
      components: desiredComponents,
    })
  ) {
    hasChanges = true;
  }

  // No schema (DDL) changes to apply. Registry-only metadata (versions,
  // localized, status, labels, description) can still have changed, and it does
  // not surface as a schema diff — so run the idempotent metadata sync before
  // returning, otherwise a metadata-only edit (e.g. toggling `versions`) would
  // not persist until the dev server restarts.
  if (!hasChanges) {
    // Provisioning for the path where nothing is applied. It has to be INSIDE this branch: a
    // disable that needs DDL to put the main columns back reaches here before the apply has added
    // them, so a restore run now would find nothing to copy, copy nothing, and still record the
    // transition as finished — after which the post-apply pass skips it and the recreated columns
    // stay empty while the content sits in a companion nothing reads.
    //
    // A missing `_locales` table produces no schema diff either, because companion tables are
    // excluded from it, so `hasChanges` stays false and this is the only pass that repairs it.
    const noDdlProvisioning = await ensureLocalizedCompanionsForReload(
      adapter,
      ownedConfig,
      fieldGroupTables,
      deferredEntities
    );

    // The same gate the post-apply path applies. A failed restore would otherwise reach
    // `syncCodeFirstMetadataOnly` below and publish the non-localized metadata anyway — pointing
    // reads at main while its values are still the pre-localization ones.
    if (noDdlProvisioning.restoreFailed.length > 0) {
      logger?.error(
        `[nextly] Localization stays on for ${noDdlProvisioning.restoreFailed.join(", ")}: their ` +
          `content could not be copied back out of the translations table. Fix the error above ` +
          `and save again — the content is intact where it is.`
      );
      undoOptimisticReloadWork();
      return;
    }

    // Only sync when the schema is genuinely in step (every entity had a zero-op
    // diff). If a real schema change was deferred (unsafe/needs review) or a diff
    // threw, syncing would persist `fields` that disagree with the physical
    // table, so skip and let a later clean reload / restart reconcile.
    if (!deferredSchemaChange) {
      const synced = await syncCodeFirstMetadataOnly(
        resolve,
        newConfig,
        logger,
        opts?.atStart === true
      );
      // Every diff was zero-op and the sync ran, so the stored field lists and
      // the physical tables are in step: nothing is ahead of its table, and a
      // refusal recorded by an earlier reload is over. Gated on the sync having
      // SUCCEEDED -- a failed one leaves the metadata wherever it was, which is
      // not a statement that anything caught up.
      //
      // The mirror of this is the deliberate absence of any publish on the
      // OTHER `!hasChanges` path. There the sync is skipped precisely so that
      // refused `fields` are not persisted, so nothing moved ahead of its table
      // and nothing landed either. Replacing the set there would clear a
      // refusal an earlier reload correctly recorded, and take working cards
      // away for the rest of the session.
      // Per kind, because each kind's sync succeeds or fails on its own: a
      // collection sync that ran says nothing about a single a previous reload
      // refused, and clearing that too would publish a card over a table the
      // single's metadata is still ahead of.
      // 🔴 The scope flag alone does not say the scope caught up. The singles
      // sync reports a per-slug refusal by RESOLVING with errors, and
      // `syncCodeFirstMetadataOnly` keeps those singles' prior snapshot and
      // leaves `singles` true -- so reading the flag alone cleared the whole
      // deferral set while a single the sync had just refused still described
      // itself the old way. `refreshSingleSources` would then republish those
      // stale fields and its cards would query columns the table does not have.
      // Published through the same helper the DDL paths use, so the slugs that
      // stay deferred are the ones this pass could not land rather than a
      // separate rule maintained here.
      if (synced.collections)
        await publishDeferred("collection", deferredEntities);
      if (synced.singles) {
        await publishDeferred("single", deferredEntities, synced.failedSingles);
      }
      // Publish each scope's (possibly toggled) recording policy ONLY when that
      // scope's metadata sync succeeded — a `webhooks` change surfaces as no
      // schema diff, so this is the path a live opt-out/opt-in toggle flows
      // through, but a failed field-tree sync must not activate the new opt-IN
      // while the mutation services still strip against the old fields. A
      // referenced component's field tree drives webhook payload stripping, so
      // also hold BOTH scopes' opt-ins back until the component sync succeeds:
      // otherwise a reload that both enables recording and hides a component
      // field would expand payloads against the stale component tree and leak
      // PII. Opt-OUTs ignore this gate (see publishScopeRecording).
      republishRecordingPolicies(newConfig, {
        collections: synced.collections && synced.components,
        singles: synced.singles && synced.components,
      });

      // A landing, and the one a hook-only edit takes: nothing about the tables
      // changed, so the new config IS the live one and there is no DDL for the
      // handlers to wait on. Without this the central case -- edit a hook, save
      // -- would stage the replacement and never apply it, which is the state
      // this whole change exists to end.
      //
      // A metadata-only save can still fail per scope or per single, and the
      // sync deliberately keeps the prior snapshot for those -- so their
      // validation and serialization still run against the old field tree, and
      // a handler written for a field only the new tree has would have it
      // ignored. Judged on the same dimensions as the post-DDL path. The
      // deferred set is empty here -- this branch is gated on
      // `!deferredSchemaChange`, which every deferral sets -- and is passed
      // anyway so the condition is read from the set itself rather than from
      // an invariant maintained at six other sites.
      // Withheld by not committing, and without the field-type rollback: the
      // sync that failed here is the metadata one, and this path is reached
      // only when every diff was empty, so the live schema already matches what
      // the new field types describe.
      const dimensions: ReloadDimensions = {
        deferredEntities,
        collections: synced.collections,
        failedCollections: synced.failedCollections,
        singles: synced.singles,
        components: synced.components,
        failedSingles: synced.failedSingles,
      };
      if (reloadAdvancedEverything(dimensions)) {
        await commitReload();
      } else {
        // The handlers wait for a reload that lands whole, but the entities whose rows this sync
        // wrote have advanced all the same, and a later reload of the definitions must find them
        // as they now are.
        adoptAdvancedEntities(entitiesHeldBack(dimensions));
      }
    } else {
      // A real schema change was deferred (unsafe / needs review) or a diff
      // threw, so the field metadata must NOT be synced — the physical table
      // disagrees. A recording OPT-OUT is still safe to honor now (recording
      // turns off, no payload is built against any field tree), and skipping it
      // would keep a newly opted-out entity's events flowing to the outbox until
      // a later clean reload or restart. Reconcile with both scopes unsynced so
      // opt-outs apply immediately while opt-ins stay gated on a good sync.
      republishRecordingPolicies(newConfig, {
        collections: false,
        singles: false,
      });
      // The physical tables still match the PREVIOUS config, so the previous
      // field types are the ones that describe them.
      undoOptimisticReloadWork();

      // Publishes NOTHING, deliberately, and not per entity. This branch skips
      // `syncCodeFirstMetadataOnly` for EVERY entity, not just the deferred
      // one, so nobody's field tree was refreshed -- an unaffected collection's
      // edited handler would run against its old serialized metadata, which is
      // the same mismatch the deferred entity is being protected from. Holding
      // one entity's hooks back while publishing another's would need the
      // sync to run per entity first, and this branch does not run it at all.
      //
      // Their edits land on the next clean reload, which is one save away.
    }
    return;
  }

  // Preserve registered collections that aren't in the code config (e.g.
  // Schema-Builder ones). HMR only knows nextly.config.ts; the shared helper
  // owns both the merge and the policy for an unreadable registry, so this
  // path and `db:sync` cannot drift apart again.
  //
  // A collection or Single removed from code, a departed plugin's Single among them, is not
  // preserved. Its row's
  // stored fields would become desired schema, so this apply would create its
  // dropped tables again or alter kept ones to match the row, and a table that
  // had drifted from its row would hold up the whole apply on a confirmation.
  // Left out, the apply never names it, and the drop guard keeps drizzle-kit
  // from dropping a table outside the desired schema.
  const declaredCollections = declaredSlugsOf(newConfig.collections);
  const declaredSingles = declaredSlugsOf(newConfig.singles);
  Object.assign(
    desiredCollections,
    await mergeRegisteredCollectionsSafely(
      desiredCollections,
      async () =>
        withoutRemovedFromCode(
          "collection",
          await registeredCollections,
          declaredCollections
        ),
      logger
        ? { warn: (m: string) => logger.warn(`[Nextly HMR] ${m}`) }
        : undefined
    )
  );

  // Same preservation for singles created via the UI (registry-only).
  try {
    const singleRegistry = (await resolve(
      "singleRegistryService"
    )) as SingleRegistrySurface;
    if (typeof singleRegistry?.getAllSingles === "function") {
      // Removed from code: left out, for the reason given above the
      // collections merge.
      const dbSingles = withoutRemovedFromCode(
        "single",
        await singleRegistry.getAllSingles(),
        declaredSingles
      );
      // The merge the collections and `db:sync` use.
      Object.assign(
        desiredSingles,
        mergeRegisteredEntities(desiredSingles, dbSingles, (row, base) => ({
          ...base,
          status: row.status === true,
        }))
      );
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger?.warn(
      `[Nextly HMR] Could not load existing singles to preserve them ` +
        `during code-first apply: ${msg}. UI-created singles may be ` +
        `flagged for drop this cycle.`
    );
  }

  // Same preservation for components created via the UI (registry-only).
  try {
    const componentRegistry = (await resolve(
      "fieldGroupRegistryService"
    )) as ComponentRegistrySurface;
    if (typeof componentRegistry?.getAllComponents === "function") {
      Object.assign(
        desiredComponents,
        mergeRegisteredEntities(
          desiredComponents,
          await componentRegistry.getAllComponents(),
          (_row, base) => base
        )
      );
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger?.warn(
      `[Nextly HMR] Could not load existing components to preserve them ` +
        `during code-first apply: ${msg}. UI-created components may be ` +
        `flagged for drop this cycle.`
    );
  }

  // One batch pipeline call with the full snapshot. The pipeline runs its
  // own introspect + diff inside (the gate's diff above is for safety
  // classification only), so it's self-contained.
  const databaseName =
    dialect === "mysql"
      ? extractDatabaseNameFromUrl(appDatabaseUrl(process.env)?.url)
      : undefined;

  // The registry merges above add back every declared entity the desired schema lacks, from its
  // row: a held one is left out again.
  leaveOutHeld();

  const desired: DesiredSchema = {
    collections: desiredCollections,
    singles: desiredSingles,
    components: desiredComponents,
  };

  // Per-call factory (not the DI-bound applyDesiredSchema in
  // pipeline/index.ts) so we can thread MySQL databaseName + the
  // resolved adapter into the F3 PushSchemaPipeline at this site.
  // F8 will collapse both seams into the unified pipeline.
  // The terminal's, told of this reload's Singles, unless the caller gives one.
  const promptDispatcher =
    opts?.dispatcher ?? reloadPromptDispatcher(newConfig, dialect);
  const apply = createApplyDesiredSchema({
    applyPipeline: (desiredArg, sourceArg, channelArg) => {
      const pipeline = new PushSchemaPipeline({
        executor: new DrizzleStatementExecutor(dialect, db),
        renameDetector: new RegexRenameDetector(),
        // F5 PR 5: real classifier emits add_not_null_with_nulls,
        // add_required_field_no_default, and type_change events from the
        // typed Operation[] stream. ClackTerminalPromptDispatcher renders
        // them in the terminal; RealPreCleanupExecutor runs UPDATE/DELETE.
        classifier: new RealClassifier(),
        promptDispatcher,
        preRenameExecutor: noopPreRenameExecutor,
        preCleanupExecutor: new RealPreCleanupExecutor(),
        // F8 PR 5: real journal from DI; falls back to noop if DI
        // hasn't registered it yet (very-early HMR cycles).
        migrationJournal: migrationJournal ?? noopMigrationJournal,
        // F10 PR 3: HMR applies print a terminal box + write the
        // NDJSON line. Same singleton across HMR cycles.
        notifier: getProductionNotifier(),
        // The adapter `db` belongs to: a SQLite push runs in its transaction.
        adapter: liveAdapter,
      });
      return pipeline.apply({
        desired: desiredArg,
        db,
        dialect,
        source: sourceArg,
        promptChannel: channelArg,
        databaseName,
        // A field the config makes translated keeps its value as this language's.
        defaultLocale: newConfig?.localization?.defaultLocale ?? "en",
      });
    },
    // Unused for source='code' — HMR skips the version check.
    readSchemaVersionForSlug: () => Promise.resolve(null),
    // Unused for HMR — we don't surface bumped versions in the log.
    readNewSchemaVersionsForSlugs: () => Promise.resolve({}),
  });

  // Before the apply, so an entity gaining localization has its existing content copied into the
  // companion while the main table still carries it. The apply's DROP of those columns is then a
  // cleanup rather than a loss, and it no longer matters whether the operator confirms it.
  //
  // A field leaving translation that was refused stops the reload here too, before this pass
  // changes anything (`unlessLeavingRefused`).
  const preservation = await unlessLeavingRefused(
    stoppedBeforeApply(leaving, deferredEntities, message =>
      logger.error(message)
    ),
    () =>
      ensureLocalizedCompanionsForReload(
        adapter,
        ownedConfig,
        fieldGroupTables,
        deferredEntities,
        "beforeApply"
      )
  );

  // The apply is what removes the translatable columns from the main table. Running it after a
  // copy that did not complete would take the only remaining copy of those values with it, and no
  // later resume could reconstruct them — introspection would no longer find the columns to read.
  // So the whole apply waits rather than proceeding entity by entity: the schema stays as it is,
  // the content stays where it is, and the next save retries the copy from a position that still
  // has everything.
  if (preservation.preservationFailed.length > 0) {
    const names = preservation.preservationFailed.join(", ");
    logger.error(
      `[nextly] Schema changes were not applied: the content of ${names} could not be made ready ` +
        `for this change (see above), and applying now could lose it. Fix the error above and ` +
        `save again.`
    );
    // The schema and metadata never landed, so the previous config is still the
    // one describing the database, and the work applied ahead of the schema
    // pass has to come back with it.
    undoOptimisticReloadWork();
    return;
  }

  // The snapshot registered above was taken before the pass ran, and the pipeline reuses it rather
  // than introspecting again. A transition can relax a retained column — and on SQLite, which
  // cannot change nullability, it drops one — so an apply working from that snapshot re-emits a
  // DROP for a column that is already gone and fails. Dropping the cache costs one introspection,
  // and only in the cycle where a transition actually happened.
  if (preservation.schemaChanged) clearLiveSnapshots();

  // A field leaving translation gets its main column without its Required or Unique setting, so the
  // apply asks nothing about rows it has no value for yet; the setting follows the values below.
  const applyResult = await apply(
    withLeavingSettingsHeld(desired, leaving.entries),
    "code",
    { promptChannel: "terminal" }
  );
  // A refused apply leaves the tables as they were, so the rows a start held still say what the
  // fields were: held again, for the reload that retries it once the cause is fixed.
  if (!applyResult.success && held.atStart !== undefined) {
    holdRecordedAtStart(held.atStart);
  }

  if (applyResult.success) {
    // Create the `_locales` companion of every localized entity, now that the apply
    // has produced their main tables. `next dev` routes config edits here rather
    // than through the CLI watcher, so without this an entity turned localized under
    // ordinary HMR had its companion registered in the runtime registry while the
    // database had no such table — non-default writes were then refused until a
    // restart. Runs after the apply because the companion carries a foreign key to
    // its main table, which a brand-new entity does not have before it.
    const postApply = await ensureLocalizedCompanionsForReload(
      adapter,
      ownedConfig,
      fieldGroupTables,
      deferredEntities
    );

    // An entity whose content could not be copied back onto main is left alone, exactly as the
    // pre-apply pass leaves an entity whose content could not be copied INTO its companion.
    // Publishing the non-localized configuration now would point reads at main while its values
    // are still the pre-localization ones, let editors write on top of them, and then let a later
    // successful retry copy the companion's older values over those edits. The registry keeps
    // describing the entity as localized until the copy succeeds, so reads keep resolving through
    // the companion that still holds the content.
    //
    // The same holds for a field leaving translation whose move did not finish
    // (`moveFieldsLeavingOnReload`): its translations column keeps every language until a save
    // finishes it, and the settings follow the values through a second apply of the whole config.
    const stopped = [
      ...postApply.restoreFailed,
      ...(await moveFieldsLeavingOnReload({
        adapter: adapter as unknown as DrizzleAdapter,
        entries: leaving.entries,
        deferred: deferredEntities,
        config: ownedConfig,
        blockedBy: postApply.restoreFailed,
        // The live snapshot the pipeline reuses predates the first apply, so it is dropped first.
        push: () => {
          clearLiveSnapshots();
          return apply(desired, "code", { promptChannel: "terminal" });
        },
        report: message => logger.error(message),
      })),
    ];
    if (stopped.length > 0) {
      logger.error(translationStaysOn(stopped));
      // Deliberately publishes NOTHING. The DDL landed, so the previous field
      // types are not restored either -- they describe tables that now exist.
      // But this returns ahead of the metadata sync and the runtime-schema
      // refresh below, so `SchemaRegistry` and `CollectionsHandler` still hold
      // every entity's pre-change descriptor: a handler published here would
      // reach for a column the runtime cannot see yet, which is the same
      // mismatch one layer along from the one this branch exists to prevent.
      //
      // Leaving the handlers as they are keeps them in step with the runtime
      // that is actually installed. Publishing per-entity here would mean
      // refreshing per-entity first, and the surrounding i18n publish is
      // all-or-nothing by design -- changing that belongs with that code, not
      // with a hooks change.
      return;
    }

    // Publish each scope's recording policy only AFTER its field-tree metadata
    // sync succeeds (see the assignment after the syncs below): the DDL applied,
    // but if a sync then fails, activating the new decision while the mutation
    // services still read stale fields would record/suppress events against the
    // wrong stripping config. Tracked per scope so a partial failure (e.g.
    // singles fail) does not block the committed scope's decisions.
    let collectionSynced = true;
    let singleSynced = true;
    // The singles sync reports per-slug failures rather than rejecting, and
    // those entities keep serialising against their previous field tree.
    let failedSingleMetadata = new Set<string>();
    // The collections the sync reported as not written, read the same way.
    let failedCollectionMetadata: ReadonlySet<string> = new Set<string>();
    let componentSynced = true;
    // Sync dynamic_collections metadata so the fields JSON reflects the
    // new config. The pipeline above only applies DDL to dc_<slug>; without
    // this call, admin-UI queries still read the old field list until the
    // server restarts and registerServices runs syncCodeFirstCollections.
    try {
      const registry = (await resolve(
        "collectionRegistryService"
      )) as CollectionRegistrySurface;
      const codeFirstConfigs = buildCollectionSyncPayload(
        (newConfig.collections ?? []).filter(notHeld("collection")),
        newConfig.plugins
      );
      const collectionSync = await registry.syncCodeFirstCollections(
        codeFirstConfigs,
        seedingOptions(opts?.atStart === true)
      );

      // The pipeline just created any missing tables and altered the edited
      // ones, and the registry's rows still say `pending` for both; see
      // `migratedSlugs` for the two ways that happens and what is excluded.
      await markApplied(
        registry,
        migratedSlugs(
          "collection",
          collectionSync,
          targets,
          liveByTable,
          deferredEntities
        )
      );

      // 🔴 The same reading the metadata-only landing makes, because this is
      // the same sync answering the same way. A per-collection failure RESOLVES
      // with `errors[]` rather than rejecting, so a `catch` alone sees a partial
      // failure as a clean pass -- and `collectionSynced` gates two things that
      // must not act on metadata the registry did not accept: the recording
      // policies, and the hook publication below. Both would then run against a
      // field tree that is not the one stored.
      const failedCollections = unwrittenSlugs(collectionSync);
      failedCollectionMetadata = new Set(failedCollections);

      // 🔴 Published HERE, on the path where the metadata sync actually ran,
      // and not before the branch above. Computing it earlier looked equivalent
      // and was not: a reload carrying ONLY a refused change never reaches this
      // sync at all, so its registry still describes the unchanged table, and
      // announcing a deferral for it would withhold cards that work. The slugs
      // this sync could not store travel with the refused ones: their tables
      // moved and their metadata did not.
      await publishDeferred("collection", deferredEntities, failedCollections);

      if (failedCollections.length > 0) {
        collectionSynced = false;
        logger?.warn(
          `[Nextly HMR] collection metadata sync failed for ${failedCollections.join(", ")}`
        );
      }
    } catch {
      // Non-fatal: DDL was applied; metadata sync failed. The next boot
      // or HMR cycle will retry via registerServices.
      //
      // 🔴 The deferral is published from HERE too, not only from the success
      // path. A sync that REJECTS stored nothing, so every table this apply
      // moved now has a registry row describing the shape it had before --
      // and leaving the previous set standing (usually empty) said the
      // opposite, publishing sources over tables that had just changed under
      // them. The whole configured set, because a rejection carries no report
      // of which entities it got to: the precise set is unknowable here, and
      // a withheld card that works is recoverable where a card querying a
      // column that no longer exists is not. The next successful reload
      // replaces this, and a restart clears it.
      await publishDeferred(
        "collection",
        deferredEntities,
        targets.map(target => target.slug)
      );
      collectionSynced = false;
    }

    // Mirror the same metadata sync for singles — keeps dynamic_singles.fields
    // in step with the DDL changes the pipeline just applied.
    try {
      const singleReg = (await resolve(
        "singleRegistryService"
      )) as SingleRegistrySurface;
      const codeFirstSingleConfigs = buildSingleSyncPayload(
        (newConfig.singles ?? []).filter(notHeld("single")),
        newConfig.plugins
      );
      let failedSlugs = new Set<string>();
      if (codeFirstSingleConfigs.length > 0) {
        // syncCodeFirstSingles resolves with an errors[] rather than rejecting;
        // a per-single failure means its serialized metadata is stale, so that
        // slug keeps its prior default snapshot below rather than the new fields.
        const singleSync = await singleReg.syncCodeFirstSingles(
          codeFirstSingleConfigs,
          seedingOptions(opts?.atStart === true)
        );
        failedSlugs = failedSingleSlugs(singleSync);
        failedSingleMetadata = failedSlugs;

        // The same two-way re-marking as the collections', from the same
        // report: a single's row is reset to `pending` by an edit exactly as
        // a collection's is, and the snapshot half alone saw only the created
        // tables.
        await markApplied(
          singleReg,
          migratedSlugs(
            "single",
            singleSync,
            singleTargets,
            liveByTable,
            deferredEntities
          )
        );
      }
      // On the singles' own sync path, whatever the collection sync did: a
      // refused single is ahead of its table exactly as a collection is, and
      // this sync is the one that put it there. A single whose metadata this
      // sync could not store is withheld with them -- its table moved and its
      // field list did not.
      await publishDeferred("single", deferredEntities, failedSlugs);
      // Refresh the live default source after the sync: successful singles adopt
      // the new config; a single whose sync failed keeps its prior snapshot so
      // its new fields never pair with stale serialized metadata.
      singleReg.setCodeFirstSingles?.(newConfig.singles ?? [], {
        // A held single keeps its prior snapshot too: its table and row keep the stored shape.
        keepPriorFor: new Set([
          ...failedSlugs,
          ...(newConfig.singles ?? [])
            .filter(single => !notHeld("single")(single))
            .map(single => String(single.slug)),
        ]),
      });
    } catch {
      // Non-fatal: same reasoning as collection metadata sync above, and the
      // deferral is published for the same reason — a rejected sync leaves
      // every moved table described by the field list it had before.
      await publishDeferred(
        "single",
        deferredEntities,
        singleTargets.map(target => target.slug)
      );
      singleSynced = false;
    }

    // Sync dynamic_components metadata — keeps dynamic_components.fields
    // in step with the DDL changes the pipeline just applied.
    try {
      const compReg = (await resolve(
        "fieldGroupRegistryService"
      )) as ComponentRegistrySurface;
      // 🔴 Deferred groups are excluded here too, not only from the DDL.
      //
      // Skipping a group's schema change and then persisting its new `fields`
      // is the worst of both: the registry would describe columns the table
      // does not have, and the next restart would build a runtime schema from
      // that description and fail every read and write for it. The metadata and
      // the storage it describes move together or not at all.
      const codeFirstComponentConfigs = buildComponentSyncPayload(
        (newConfig.fieldGroups ?? [])
          .filter(notHeld("fieldGroup"))
          .filter(group => !skippedComponentSlugs.has(group.slug ?? "")),
        newConfig.plugins
      );
      if (codeFirstComponentConfigs.length > 0) {
        // A group the sync reports rather than writes leaves the registry behind the DDL the
        // pipeline just applied: the reload is not in step, as it is not when the sync throws.
        const failed = componentSyncErrors(
          await compReg.syncCodeFirstComponents(codeFirstComponentConfigs)
        );
        if (failed.length > 0) {
          componentSynced = false;
          logger?.warn(
            `[Nextly HMR] component sync left groups unwritten:\n  - ${failed.join("\n  - ")}`
          );
        }
      }
    } catch {
      // Non-fatal: same reasoning as collection/single metadata sync above.
      componentSynced = false;
    }

    // Activate each scope's recording policy once its OWN field tree AND the
    // shared component field tree are in step — never before. Webhook payload
    // stripping resolves sensitive fields through the component registry too
    // (webhookFieldTree / expandComponentFields), so a failed component sync
    // holds both scopes' new decisions back; but a singles-only sync failure no
    // longer blocks the committed collections' decisions (and vice versa).
    republishRecordingPolicies(
      newConfig,
      {
        collections: collectionSynced && componentSynced,
        singles: singleSynced && componentSynced,
      },
      deferredEntities
    );

    // Pre-compute fresh Drizzle table objects for all affected collections,
    // singles, and components. Synchronous (schema generation, no DB I/O).
    // Shared between the cache-refresh blocks below so we don't generate twice.
    const collectionFreshTables = new Map<string, unknown>();
    const singleFreshTables = new Map<string, unknown>();
    const componentFreshTables = new Map<string, unknown>();
    // Companion `_locales` tables for localized collections (i18n M3b-2), keyed
    // by companion table name — registered alongside the main tables below.
    const companionFreshTables = new Map<string, unknown>();
    try {
      const { buildCompanionRuntimeTable } = await import(
        "../domains/i18n/runtime/companion-registration"
      );
      for (const c of Object.values(desiredCollections)) {
        // `localized` now travels on the DesiredCollection entry (set above from
        // the config target), so the main table is regenerated without the
        // translatable columns and the companion is registered.
        const localized = storesPerLanguage(c);
        const { table } = generateRuntimeSchema(
          c.tableName,
          c.fields as Parameters<typeof generateRuntimeSchema>[1],
          dialect,
          { status: c.status === true, localized }
        );
        collectionFreshTables.set(c.tableName, table);
        if (localized) {
          const companion = buildCompanionRuntimeTable({
            slug: c.slug ?? c.tableName,
            tableName: c.tableName,
            fields: c.fields as { name: string; type: string }[],
            dialect,
            // companion carries a per-locale `_status` column when the
            // collection has Draft/Published (mirrors loadCompanionSchema). M9.
            localized: true,
            status: publishesPerLanguage(c),
          });
          if (companion) {
            companionFreshTables.set(
              companion.companionTableName,
              companion.table
            );
          }
        }
      }
      for (const s of Object.values(desiredSingles)) {
        // i18n: a localized single omits its translatable columns from the main
        // runtime table and registers the companion `single_<slug>_locales` table —
        // mirrors the collection branch above.
        const localized = storesPerLanguage(s);
        const { table } = generateRuntimeSchema(
          s.tableName,
          s.fields as Parameters<typeof generateRuntimeSchema>[1],
          dialect,
          { status: s.status === true, localized }
        );
        singleFreshTables.set(s.tableName, table);
        if (localized) {
          const companion = buildCompanionRuntimeTable({
            slug: s.slug ?? s.tableName,
            tableName: s.tableName,
            fields: s.fields as { name: string; type: string }[],
            dialect,
            localized: true,
            status: publishesPerLanguage(s),
          });
          if (companion) {
            companionFreshTables.set(
              companion.companionTableName,
              companion.table
            );
          }
        }
      }
      // Components must use the component schema generator, NOT the collection/
      // single generateRuntimeSchema. Components link to their parent document
      // via _parent_id/_parent_table/_parent_field/_order; the collection
      // generator instead injects id/title/slug base columns and omits
      // _parent_id. Using it here clobbered the correct boot-time descriptor,
      // breaking every component read (filter by _parent_id) and write (insert
      // _parent_*) after an HMR config reload.
      const fieldGroupSchemaService = new FieldGroupSchemaService(dialect);
      // The discriminator each component table actually carries, taken from the
      // batched snapshot this reload already read rather than probed again. That
      // snapshot covers every managed table including the component ones, so a
      // second introspection here would be a duplicate round trip on the HMR
      // path — and `chooseTypeColumns` needs nothing the snapshot does not hold.
      const componentTypeColumns = chooseTypeColumns(
        liveSnapshot.tables.map(table => ({
          table: table.name,
          columns: table.columns.map(column => column.name),
        })),
        Object.values(desiredComponents).map(comp => comp.tableName),
        // Read before the apply, not here: see the probe block above.
        identifierCase
      );
      for (const comp of Object.values(desiredComponents)) {
        // i18n: a localized component omits its translatable columns from the main
        // comp_ runtime table and registers the companion `comp_<slug>_locales` table.
        const localized = storesPerLanguage(comp);
        const table = fieldGroupSchemaService.generateRuntimeSchema(
          comp.tableName,
          comp.fields,
          {
            localized,
            typeColumn:
              componentTypeColumns.get(comp.tableName) ??
              STORAGE_FORMAT.columns.type,
          }
        );
        componentFreshTables.set(comp.tableName, table);
        if (localized) {
          const companion = buildCompanionRuntimeTable({
            slug: comp.slug ?? comp.tableName,
            tableName: comp.tableName,
            fields: comp.fields as { name: string; type: string }[],
            dialect,
            localized: true,
            status: false,
          });
          if (companion) {
            companionFreshTables.set(
              companion.companionTableName,
              companion.table
            );
          }
        }
      }
    } catch {
      // Non-fatal: all refresh blocks below will no-op on empty maps.
    }

    // Refresh SchemaRegistry.dynamicSchemas — used by the adapter's CRUD
    // path (INSERT / UPDATE / DELETE) for dc_*, single_*, and comp_* tables.
    try {
      const schemaReg = (await resolve(
        "schemaRegistry"
      )) as SchemaRegistrySurface;
      for (const [tableName, table] of collectionFreshTables) {
        schemaReg.registerDynamicSchema(tableName, table);
      }
      for (const [tableName, table] of singleFreshTables) {
        schemaReg.registerDynamicSchema(tableName, table);
      }
      for (const [tableName, table] of componentFreshTables) {
        schemaReg.registerDynamicSchema(tableName, table);
      }
      // Localized companion `_locales` tables (i18n M3b-2) — same resolver so
      // the adapter can reach them for reads/writes once M4 wires the joins.
      for (const [tableName, table] of companionFreshTables) {
        schemaReg.registerDynamicSchema(tableName, table);
      }
      // Plugin and app extension tables, re-registered because a reload
      // recompiles them: a stale Drizzle object describes a table whose
      // columns have since changed. The same registration boot performs, and
      // it retracts what the new config no longer declares.
      registerExtensionTables(schemaReg, getActiveExtensionSchema(dialect));
    } catch {
      // Non-fatal: next request will still fail with stale schema, but
      // a server restart will recover. Log is intentionally omitted here
      // to avoid noise — the DDL itself succeeded.
    }

    // Refresh CollectionFileManager.schemaRegistry — used by the SELECT /
    // GET query path for collections (loadDynamicSchema). Singles GET goes
    // through the adapter (SchemaRegistry above), so only dc_* tables need
    // this second refresh.
    try {
      const collHandler = (await resolve(
        "collectionsHandler"
      )) as CollectionsHandlerSurface;
      for (const [tableName, table] of collectionFreshTables) {
        collHandler.refreshCollectionSchema(tableName, table);
      }
    } catch {
      // Non-fatal: same reasoning as SchemaRegistry block above.
    }
    // The types' tables are now built from their declared fields, with the
    // kept ones left out: recorded, so the next reload rebuilds them again
    // only when a field moves between the two.
    noteHeldBackServed(heldBackChanged);

    // Signal all connected browser tabs to reload so they immediately
    // reflect the updated schema without a manual F5.
    try {
      const { broadcastDevReload } = await import(
        "../runtime/dev-reload-broadcaster"
      );
      broadcastDevReload();
    } catch {
      // Non-fatal.
    }

    // Handlers go in only when every dimension of this reload advanced: the
    // DDL applied for every entity, and the collection, single and component
    // metadata all synced. This is also the path a save that changes only a
    // hook takes -- its diff is empty, the apply has nothing to do and reports
    // success, so every dimension is trivially clean and the edit lands.
    // Withholding is simply not committing: nothing is applied until the thunk
    // runs, so the previous handlers stay in place on their own. It must NOT
    // take the field-type rollback with it -- this branch is inside
    // `applyResult.success`, so the DDL and the runtime schema caches were
    // generated FROM the newly loaded field types, and putting the previous
    // ones back would leave validation and storage transforms running the old
    // definitions against the landed schema.
    const dimensions: ReloadDimensions = {
      deferredEntities,
      collections: collectionSynced,
      failedCollections: failedCollectionMetadata,
      singles: singleSynced,
      components: componentSynced,
      failedSingles: failedSingleMetadata,
    };
    if (reloadAdvancedEverything(dimensions)) {
      await commitReload();
    } else {
      // Withheld handlers do not hold the definitions back with them: an entity whose table and
      // registry row both moved is described by its new definition from here on, and one held
      // back keeps the definition it had (`adoptCommittedEntities`).
      adoptAdvancedEntities(entitiesHeldBack(dimensions));
    }
  }

  if (!applyResult.success) {
    const code = applyResult.error.code;

    // The DDL never landed, so the live tables still match the previous config
    // and the previous field types are the ones that describe them. Same
    // reasoning as the deferred-diff branch above.
    undoOptimisticReloadWork();

    // The DDL apply failed (needs-TTY confirmation, an executor error, ...), so
    // the field-tree syncs and the recording republish under `if (success)` were
    // skipped. Existing tables and services stay writable, though, so a recording
    // OPT-OUT loaded this cycle must still take effect — recording off builds no
    // payload, so the un-synced field tree is irrelevant, and leaving the old
    // record-enabled decision active would keep leaking the newly private
    // entity's events. Reconcile with both scopes unsynced: opt-outs apply now,
    // opt-ins stay gated on a later clean apply (mirrors the deferred path above).
    republishRecordingPolicies(newConfig, {
      collections: false,
      singles: false,
    });

    if (code === "CONFIRMATION_REQUIRED_NO_TTY") {
      // Boot-time + HMR runs in a request-handler context where the
      // dev server's TTY is not directly attached to the prompt
      // dispatcher's stdin. Renames + drops can't be confirmed
      // safely from here. The pure-additive pipeline already
      // applied any safe changes; only structural changes are
      // pending. Surface a top-level, scannable instruction so the
      // user knows exactly what to do, rather than burying it in
      // a "FAILED" line that reads like a bug.
      const detail = ttyRequiredDetail(applyResult.error.message);
      consoleLogger.warn(
        `\n[Nextly] Schema change needs your confirmation:\n` +
          `  ${detail}\n${underscoredRenameHints(applyResult.error.details)}\n` +
          `Renames + drops auto-apply only when you confirm them.\n` +
          `To apply, run one of:\n` +
          `  • pnpm nextly db:sync         (prompts in this terminal)\n` +
          `  • pnpm nextly migrate:create  (generates a committable migration)\n` +
          `  • Use the admin UI Schema Builder at /admin\n\n` +
          `Pure-additive changes (new fields, new collections) apply\n` +
          `automatically on dev start; only structural changes need\n` +
          `explicit confirmation.\n`
      );
    } else {
      logger?.error(
        `[Nextly HMR] Batch apply failed (${code}): ${applyResult.error.message}`
      );
    }
  }
}

/**
 * The lines the "needs your confirmation" message prints beneath the refusal's detail: one for each
 * rename of a Single's column an earlier release named with a leading underscore
 * (`underscoredColumnHint`), each ending in a newline, or nothing. Asked of the pairs the refusal
 * carries (`ttyRequiredRenames`), every one of them, rather than read back from its text, which
 * lists three.
 */
function underscoredRenameHints(details: unknown): string {
  return ttyRequiredRenames(details)
    .flatMap(rename => {
      const hint = underscoredColumnHint({
        table: rename.tableName,
        expected: rename.toColumn,
        standing: rename.fromColumn,
      });
      return hint === undefined ? [] : [`  ${hint}\n`];
    })
    .join("");
}

/**
 * Gives each code-first entity the fields its registry row records from before this apply, which
 * the registry sync after it replaces: on SQLite a relationship switched between one related entry
 * and many is told by nothing else. A development start has already synced the rows, so it held
 * them from before that sync (`holdRecordedAtStart`), and its apply takes those.
 */
async function recordRegistryHistory(args: {
  collections: Record<string, DesiredCollection>;
  singles: Record<string, DesiredSingle>;
  components: Record<string, DesiredFieldGroup>;
  resolve: (name: string) => unknown;
  adapter: AdapterLike;
}): Promise<RecordedAtStart | undefined> {
  const atStart = takeRecordedAtStart();
  // Whether a registry table is there, so a registry that cannot be read refuses the reload while
  // one not created yet reads as empty (`registryRows`).
  let tableNames: Promise<string[]> | undefined;
  const registryTableExists = async (name: string): Promise<boolean> => {
    tableNames ??= args.adapter.listTables();
    return (await tableNames).some(table => table.toLowerCase() === name);
  };
  recordFieldsOnto(
    args.collections,
    atStart?.collections ??
      (await registryRows(
        async () =>
          (
            (await args.resolve(
              "collectionRegistryService"
            )) as CollectionRegistrySurface
          )?.getAllCollections?.(),
        { kind: "collections", tableExists: registryTableExists }
      ))
  );
  recordFieldsOnto(
    args.components,
    atStart?.components ??
      (await registryRows(
        async () =>
          (
            (await args.resolve(
              "fieldGroupRegistryService"
            )) as ComponentRegistrySurface
          )?.getAllComponents?.(),
        { kind: "components", tableExists: registryTableExists }
      ))
  );
  recordFieldsOnto(
    args.singles,
    atStart?.singles ??
      (await registryRows(
        async () =>
          (
            (await args.resolve(
              "singleRegistryService"
            )) as SingleRegistrySurface
          )?.getAllSingles?.(),
        { kind: "singles", tableExists: registryTableExists }
      ))
  );
  // What a start held, for a refused apply to hold again.
  return atStart;
}

/**
 * Writes each held entity's registry row back to the fields a development start found in it
 * (`held.atStart`), through the same code-first syncs, so the row keeps describing its table until
 * the held change lands. Returns each held entity, as `<kind> '<slug>'`, whose row a sync did not
 * write (or every one, where a sync threw): the caller refuses the reload over any.
 */
async function restoreHeldRows(
  heldWhole: ReadonlySet<string>,
  atStart: RecordedAtStart,
  newConfig: {
    collections?: CollectionDef[];
    singles?: SingleDef[];
    fieldGroups?: ComponentDef[];
    plugins?: SourcedPlugins;
  },
  resolve: ServiceResolver
): Promise<string[]> {
  const startFields = (
    rows: readonly { slug?: unknown; fields?: unknown }[],
    slug: string | undefined
  ) => rows.find(row => row.slug === slug)?.fields;
  const restored = <T extends { slug?: string; fields?: unknown }>(
    kind: string,
    defs: readonly T[] | undefined,
    rows: readonly { slug?: unknown; fields?: unknown }[]
  ): T[] =>
    (defs ?? []).flatMap(def => {
      const fields = startFields(rows, def.slug);
      return heldWhole.has(`${kind}:${def.slug}`) && Array.isArray(fields)
        ? [{ ...def, fields }]
        : [];
    });
  const named = (kind: string, slug: string) =>
    `${kind === "fieldGroup" ? "component" : kind} '${slug}'`;
  try {
    const failed: string[] = [];
    const collections = restored(
      "collection",
      newConfig.collections,
      atStart.collections
    );
    if (collections.length > 0) {
      const result = await (
        (await resolve(
          "collectionRegistryService"
        )) as CollectionRegistrySurface
      ).syncCodeFirstCollections(
        buildCollectionSyncPayload(collections, newConfig.plugins),
        { seedPermissions: false }
      );
      failed.push(
        ...unwrittenSlugs(result).map(slug => named("collection", slug))
      );
    }
    const singles = restored("single", newConfig.singles, atStart.singles);
    if (singles.length > 0) {
      const result = await (
        (await resolve("singleRegistryService")) as SingleRegistrySurface
      ).syncCodeFirstSingles(
        buildSingleSyncPayload(singles, newConfig.plugins),
        {
          seedPermissions: false,
        }
      );
      failed.push(...unwrittenSlugs(result).map(slug => named("single", slug)));
    }
    const groups = restored(
      "fieldGroup",
      newConfig.fieldGroups,
      atStart.components
    );
    if (groups.length > 0) {
      const result = await (
        (await resolve("fieldGroupRegistryService")) as ComponentRegistrySurface
      ).syncCodeFirstComponents(
        buildComponentSyncPayload(groups, newConfig.plugins)
      );
      failed.push(
        ...unwrittenSlugs(result).map(slug => named("fieldGroup", slug))
      );
    }
    return failed;
  } catch {
    return [...heldWhole].map(key => {
      const [kind, slug] = key.split(":") as [string, string];
      return named(kind, slug);
    });
  }
}

/** How a reload's notice names each kind of entity before its slug. */
const KIND_NOUN = {
  collection: "",
  single: "single ",
  fieldGroup: "component ",
} as const;

// Decides whether a collection's ops can be auto-applied from code-first.
//
// Most destructive ops now flow into the pipeline's Classifier +
// ClackTerminalPromptDispatcher (drop_column → destructive_drop event;
// rename pairs → shrinking-pool prompt). This gate only catches the
// shapes for which the pipeline does not yet have an interactive
// resolution UX:
//
//   - drop_table: no destructive-confirm event exists for tables yet.
//   - change_column_nullable (NOT NULL adds on existing rows): pipeline
//     classifier emits add_not_null_with_nulls + asks the user, BUT
//     only when there are actually NULL rows. Tables with no NULLs flow
//     through silently — fine. Tables that DO have NULLs prompt
//     correctly. This gate is therefore a no-op for the NOT NULL case
//     today; kept here only as a future-proof slot.
//
// Pure-drop, mixed drop+add, type changes and additive changes all pass
// through to the pipeline. A type change is judged there by the values its
// column holds, as `db:sync` judges it (`typeChangeJudge`): a safe one is
// applied, a lossy one is refused unless the data-loss consent names the
// column (NEXTLY_ACCEPT_DATA_LOSS, as nobody is asked at a reload), and a
// blocked one is refused naming why, each before any statement runs.
function classifyForCodeFirst(
  operations: Operation[],
  _dialect: SupportedDialect
): { safe: true } | { safe: false; reason: string } {
  if (operations.length === 0) return { safe: true };

  const reasons: string[] = [];
  for (const op of operations) {
    if (op.type === "drop_table") {
      reasons.push(`drops table '${op.tableName}'`);
    } else if (op.type === "change_column_nullable" && !op.toNullable) {
      reasons.push(
        `adds NOT NULL to column '${op.columnName}' (would fail on existing rows without a default)`
      );
    }
  }

  if (reasons.length > 0) {
    return { safe: false, reason: reasons.join("; ") };
  }
  return { safe: true };
}

/**
 * The reloaded configuration's workflows judged with the Schema Builder's collections and Singles
 * as the registry holds them (`judgeWorkflowsWithBuilderRows`), as a start judges them. Where the
 * services are not registered yet, the code alone, as before.
 */
async function judgeReloadedWorkflows(
  config: Parameters<typeof judgeWorkflowAttachments>[0] & {
    fieldGroups?: readonly ConfiguredComponent[];
  },
  configPath: string | null
): Promise<WorkflowJudgement> {
  // Judged against the components this reload defines, which the registry does not hold yet,
  // and the registry's for any other, such as one made in the admin.
  const source = { components: config.fieldGroups ?? [] };
  const { container } = await import("../di/container");
  if (!container.has("adapter")) {
    return judgeWorkflowAttachments(config, configPath, source);
  }
  return judgeWorkflowsWithBuilderRows(
    container.get<DrizzleAdapter>("adapter"),
    config,
    configPath,
    source
  );
}
