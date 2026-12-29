/**
 * Reconciling the entities the Schema Builder made with the config, and
 * materializing the tables of those that changed.
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { isNextBuildPhase } from "@nextlyhq/adapter-drizzle/build-phase";
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { dequal } from "dequal";

import type { FieldConfig } from "../../collections/fields/types";
import type { SchemaRegistry } from "../../database/schema-registry";
import { judgeFieldGroupCyclesAtStart } from "../../domains/field-groups/field-group-cycles";
import { resolveTableColumns } from "../../domains/field-groups/storage/resolve-storage-names";
import type { I18nTransitionKind } from "../../domains/i18n/migration/transition-state";
import {
  mainTableFields,
  publishesPerLanguage,
  storesPerLanguage,
} from "../../domains/i18n/per-language-storage";
import { tableExistsAtStart } from "../../domains/schema/pipeline/diff/start-catalog-scope";
import { configTheCodeOwns } from "../../domains/schema/pipeline/registered-collections";
import type { ColumnOrigin } from "../../domains/schema/services/field-column-descriptor";
import { assertConfiguredSiblingFields } from "../../domains/schema/sibling-fields";
import {
  judgeWorkflowAttachments,
  workflowFallbackWarning,
  type BuilderWorkflowTarget,
  type WorkflowJudgement,
} from "../../domains/workflows/registry";
import { describeError } from "../../errors/describe-error";
import { NextlyError } from "../../errors/nextly-error";
import {
  builderExtensionsOf,
  installedBuilderEntities,
  publishBuilderExtensions,
} from "../../plugins/extended-types";
import {
  collectCustomPermissions,
  type collectUnresolvedPermissionTargets,
  finalizePermissionTargets,
} from "../../plugins/permissions/collect-permissions";
import type { PluginDefinition } from "../../plugins/plugin-context";
import {
  assertRegisteredKeepTheirKind,
  leftAloneWarnings,
} from "../../plugins/schema/apply-contributions";
import { reconcileBuilderContributions } from "../../plugins/schema/reconcile-builder-contributions";
import {
  type collectUnresolvedRelationTargets,
  finalizeRelationTargets,
} from "../../plugins/schema/validate-relations";
import { assertSettingsPermissionsOwned } from "../../plugins/settings-permission";
import type { FieldDefinition } from "../../schemas/dynamic-collections";
import { STORAGE_FORMAT } from "../../schemas/storage-format";
import type { FieldGroupRegistryService } from "../../services/field-groups";
import type { Logger } from "../../services/shared";
import { assertConfiguredAddresses } from "../../shared/address-rule";
import { assertPluginFieldDeclarations } from "../../shared/lib/assert-plugin-field-declarations";
import { DEFAULT_DB_CONFIG } from "../../shared/types/config";
import { warnOfBuilderProblemsAtStart } from "../builder-problems-at-start";
import { container } from "../container";
import {
  type LoadedBuilderEntity,
  loadBuilderEntities,
  workflowSidesOf,
} from "../load-dynamic-tables";
import { startRegistryNow } from "../start-reads";

import {
  allowsPluginPermissionOverride,
  handleUnresolvedExtends,
  isStrictPluginTargets,
} from "./boot-config";
import type { DeferredExtends } from "./boot-config";
import type { NextlyServiceConfig } from "./service-config";

/** The Builder entities as the registry tables hold them. */
type BuilderEntities = Awaited<ReturnType<typeof loadBuilderEntities>>;

/** What reconciling plugin contributions onto Builder entities needs. */
interface BuilderReconcileArgs {
  adapter: DrizzleAdapter;
  logger: Logger;
  schemaRegistry: SchemaRegistry | undefined;
  transformedConfig: NextlyServiceConfig;
  transformedPlugins: PluginDefinition[];
  deferredExtends: DeferredExtends;
  unresolvedRelations: ReturnType<typeof collectUnresolvedRelationTargets>;
  unresolvedPermissions: ReturnType<typeof collectUnresolvedPermissionTargets>;
}

/**
 * Finalize the deferred Builder-lane targets now the DB is reachable.
 * Builder/UI entities live in the dynamic_* registry tables (loaded by
 * `loadDynamicTables`), not in `config`, so their slugs weren't knowable
 * at fold time. A plugin extend/relation targeting a Builder collection
 * resolves here. The runtime now RECONCILES (not just existence-checks) so the
 * dev-push path converges with `migrate`: each active plugin's fields are
 * merged onto its Builder target (tagged source:"plugin"/locked) and the
 * columns materialized via the same add-only apply dev-push already uses;
 * stale plugin fields (owning plugin removed) are stripped from the registry
 * row, leaving the physical column orphaned (data-safe). A target in NEITHER
 * code/plugin NOR the Builder set is unresolved (handled per strict/graceful).
 */
export async function reconcileBuilderTargets<T>(
  args: BuilderReconcileArgs & {
    /** Runs once the merged definitions are known, before any is written. */
    beforeWrites: (
      changedComponents: ReadonlyArray<ReconciledBuilderEntity>,
      /** The Builder's collections and Singles as the workflows registry judges them. */
      builder: {
        collections: BuilderWorkflowTarget[];
        singles: BuilderWorkflowTarget[];
        /** The configuration as code still owns it (`workflowSidesOf`). */
        code: NextlyServiceConfig;
        /** The Builder registries this start could not read (`unreadRegistries`). */
        unread: readonly string[];
      }
    ) => Promise<T>;
    /**
     * Whether the plugin fields merged onto Builder entities are added to
     * their tables and registry rows. False at a production start, which
     * serves each entity as the database holds it.
     */
    materialize: boolean;
    /**
     * When a start says what is wrong in the Builder's definitions it serves
     * (`warnOfBuilderProblemsAtStart`); absent for a command's registration.
     */
    warnOfBuilderProblems?: "now" | "unless-reloaded";
  }
): Promise<T> {
  const { adapter, logger, transformedConfig } = args;
  // Always reconcile (no outer guard) so a REMOVED plugin's stale fields are
  // stripped on the next boot even when this boot has no deferred
  // extends. The reconcile is a pure read+transform; the `changed` filter
  // below keeps a plugin-free or unchanged boot write-free (no registry
  // writes, no DDL, no apply-helper imports) — the byte-for-byte no-op path.
  const builderEntities = await loadBuilderEntities(
    adapter,
    startRegistryNow()
  );

  assertRegisteredKeepTheirKind(transformedConfig, builderEntities);

  // The configuration's addresses, judged by the one address rule before the boot writes
  // anything. Only an address no registry row holds, and whose table does not exist yet, is new
  // and judged, against every address used; an existing entity keeps its address, whatever the
  // rule now says of it. A collection a demote handed to the Schema Builder is judged by its
  // record alone: the code entry still in the configuration is ignored, as the schema roads ignore
  // it (`configTheCodeOwns`), so an edit to it cannot stop the start.
  const configuredByCode = configTheCodeOwns(
    transformedConfig,
    builderEntities.collections
  );
  // From the rows just read, so nothing is read for it; it warns and never refuses. A collection
  // handed to the Schema Builder is the Builder's, whatever code entry is still there.
  if (args.warnOfBuilderProblems !== undefined) {
    warnOfBuilderProblemsAtStart({
      entities: builderEntities,
      code: configuredByCode,
      logger,
      when: args.warnOfBuilderProblems,
    });
  }
  await assertConfiguredAddresses(configuredByCode, builderEntities, table =>
    tableExistsAtStart(adapter, table)
  );
  // Their sibling fields, by the one sibling rule and as early: a pair an entity's registry row
  // does not hold is new and refused; one it holds keeps working.
  await assertConfiguredSiblingFields(
    configuredByCode,
    builderEntities,
    table => adapter.tableExists(table)
  );

  // A plugin's settings permission has to be one it owns, which is the
  // collector's answer for the config's entities and the seeder's for the
  // Builder's — so it is asked as soon as both are known, and before anything
  // below writes a registry row or runs DDL for a configuration this would
  // refuse.
  assertSettingsPermissionsOwned(
    args.transformedPlugins,
    collectCustomPermissions(transformedConfig, args.transformedPlugins),
    builderEntitySlugsOf(builderEntities)
  );

  // 🔴 One slug belongs to one KIND, and this is the first point in the boot
  // that can see both sides of it: the fold refused a plugin taking a slug
  // the config's own entities hold, but the Builder's entities live in the
  // `dynamic_*` tables and were unknowable then. Refused here rather than at
  // registration, where whichever of the two registers second is rejected by
  // a message naming neither the other kind nor its owner -- and where, for
  // a permission named `read-<slug>` and a code rule resolved by slug alone,
  // the install would be ambiguous even if both could be stored.
  const { entities, unresolved, leftAlone } = reconcileBuilderContributions(
    args.deferredExtends,
    builderEntities
  );

  if (unresolved.length > 0) {
    handleUnresolvedExtends(unresolved, transformedConfig, logger);
  }
  for (const warning of leftAloneWarnings(leftAlone)) logger.warn?.(warning);

  // A field extended onto a Builder-owned entity is not in the transformed
  // config — it was deferred until the Builder set could be read — so the
  // earlier pass never saw it. Checked here, before the columns below are
  // materialized and persisted. Mapped key by key rather than passed whole:
  // the reconciled shape still calls its field groups `components`, and a
  // structural mismatch would silently skip them.
  assertPluginFieldDeclarations({
    collections: entities.collections,
    singles: entities.singles,
    fieldGroups: entities.components,
  });
  // A field extended onto a Builder entity joins that entity's fields, so a pair it would make
  // with one already there is judged against the entity's registry row, before anything below
  // writes. A pair sharing a stored value is refused even where the row already holds it: the start
  // stops, and the way out is to rename one of the two in the Builder's definition file, then
  // `nextly migrate:create` and `nextly migrate`.
  await assertConfiguredSiblingFields(
    {
      collections: entities.collections,
      singles: entities.singles,
      fieldGroups: entities.components,
    },
    builderEntities,
    table => adapter.tableExists(table)
  );
  // Field groups placed in a cycle, judged over code and the Builder's field groups as this start
  // reconciled them, plugin extensions included, before anything below writes.
  judgeFieldGroupCyclesAtStart({
    code: transformedConfig.fieldGroups ?? [],
    registered: entities.components ?? [],
    stored: builderEntities.components ?? [],
    warn: message => logger.warn(message),
  });

  // Only touch the DB for entities whose merged field set actually differs
  // from what's persisted — keeps an unchanged/plugin-free boot write-free and
  // skips the apply-helper imports entirely.
  const dialect = adapter.getCapabilities().dialect;
  const changed: ChangedBuilderEntities = {
    collections: changedBuilderEntities(
      entities.collections,
      builderEntities.collections
    ),
    singles: changedBuilderEntities(entities.singles, builderEntities.singles),
    components: changedBuilderEntities(
      entities.components,
      builderEntities.components
    ),
  };

  // The Builder's own collections and Singles, each with the fields this start reconciled for it
  // (plugin extensions included) and the workflow its row names.
  const reconciledFields =
    (reconciled: ReadonlyArray<ReconciledBuilderEntity>) => (slug: string) =>
      reconciled.find(entity => entity.slug === slug)?.fields;
  // The code's side as code still owns it, a collection handed to the Builder left out of it.
  const sides = workflowSidesOf(transformedConfig, builderEntities, {
    collections: reconciledFields(entities.collections),
    singles: reconciledFields(entities.singles),
  });
  const judged = await args.beforeWrites(changed.components, {
    ...sides.builder,
    code: sides.config,
    unread: builderEntities.unreadRegistries ?? [],
  });

  // The changed entities this start installed: each `kind:slug` whose
  // plugin fields reached its table and registry row.
  const materialized = new Set<string>();
  // Not in `next build`, which writes nothing: a plugin's field on a Builder
  // entity reaches the database through `nextly migrate`, and the build reads
  // the entity as the database holds it.
  if (
    args.materialize &&
    changed.collections.length +
      changed.singles.length +
      changed.components.length >
      0 &&
    !isNextBuildPhase()
  ) {
    await materializeBuilderChanges({
      adapter,
      logger,
      schemaRegistry: args.schemaRegistry,
      dialect,
      builderEntities,
      changed,
      materialized,
      defaultLocale: transformedConfig.localization?.defaultLocale,
    });
  }
  // Which Builder types each plugin's fields are on, for `typesExtendedBy`
  // and the admin contributions offered only there: as each entity is
  // served, so a change not installed (a production start before
  // `nextly migrate`, or one that failed) is read as stored.
  publishBuilderExtensions(
    builderExtensionsOf({
      collections: installedBuilderEntities(
        "collection",
        entities.collections,
        changed.collections,
        builderEntities.collections,
        materialized
      ),
      singles: installedBuilderEntities(
        "single",
        entities.singles,
        changed.singles,
        builderEntities.singles,
        materialized
      ),
    })
  );

  finalizeBuilderTargets(args, builderEntities);
  return judged;
}

/** A reconciled Builder entity: its slug and merged fields. */
type ReconciledBuilderEntity = { slug: string; fields?: FieldConfig[] };

/** The reconciled Builder entities whose fields differ from the stored ones. */
interface ChangedBuilderEntities {
  collections: ReadonlyArray<ReconciledBuilderEntity>;
  singles: ReadonlyArray<ReconciledBuilderEntity>;
  components: ReadonlyArray<ReconciledBuilderEntity>;
}

/** The reconciled entities whose merged field set differs from what's stored. */
function changedBuilderEntities(
  reconciled: ReadonlyArray<ReconciledBuilderEntity>,
  loaded: LoadedBuilderEntity[]
): ReconciledBuilderEntity[] {
  return reconciled.filter(e => {
    const before = loaded.find(c => c.slug === e.slug);
    return before !== undefined && !dequal(before.fields, e.fields ?? []);
  });
}

/** What materializing changed Builder entities needs. */
interface MaterializeBuilderArgs {
  adapter: DrizzleAdapter;
  logger: Logger;
  schemaRegistry: SchemaRegistry | undefined;
  dialect: SupportedDialect;
  builderEntities: BuilderEntities;
  changed: ChangedBuilderEntities;
  /** Told each `kind:slug` whose change was installed. */
  materialized: Set<string>;
  /** The site's default language, which a translations column added here is seeded in. */
  defaultLocale: string | undefined;
}

/** The context every kind's materialization shares. */
interface MaterializeContext {
  adapter: DrizzleAdapter;
  logger: Logger;
  schemaRegistry: SchemaRegistry | undefined;
  dialect: SupportedDialect;
  /** Told each `kind:slug` whose change was installed. */
  materialized: Set<string>;
  /** The site's default language, which a translations column added here is seeded in. */
  defaultLocale: string | undefined;
  addMissingColumnsForFields: (
    adapter: DrizzleAdapter,
    logger: Logger,
    tableName: string,
    fields: FieldConfig[],
    options: { timestamps?: boolean; builtBy: ColumnOrigin }
  ) => Promise<unknown>;
}

/** One kind's changed entities, and how to persist and register them. */
interface MaterializeKindArgs {
  // Which builder made these tables. This adds columns to an existing table, so the column it
  // emits has to match the one a fresh table of the same kind would get.
  builtBy: ColumnOrigin;
  kind: string;
  changed: ReadonlyArray<ReconciledBuilderEntity>;
  loaded: LoadedBuilderEntity[];
  persist: (slug: string, fields: FieldConfig[]) => Promise<unknown>;
  // Returns the runtime table, or a promise of one: the field-group
  // implementation resolves its discriminator from the catalog first,
  // while the collection and single ones are synchronous. Typed as
  // `unknown` because a `unknown | Promise<unknown>` union collapses to
  // `unknown` anyway; the call site awaits, which is correct for both.
  // `localized` says whether the main table leaves its translatable columns to the companion.
  makeRuntime: (
    tableName: string,
    fields: FieldConfig[],
    status: boolean,
    localized: boolean
  ) => unknown;
}

/**
 * Materialize FIRST (add-only, never drops → removed-plugin columns
 * orphan, data-safe), then persist the reconciled fields on the registry
 * row, then re-register the runtime table so reads in THIS boot see the
 * new column. A per-entity failure is logged + skipped (retried next boot).
 */
async function materializeBuilderKind(
  ctx: MaterializeContext,
  args: MaterializeKindArgs
): Promise<void> {
  for (const ent of args.changed) {
    const before = args.loaded.find(c => c.slug === ent.slug);
    if (!before) continue;
    const fields = ent.fields ?? [];
    // Where the entity's translatable values live. Kept per language, a translatable field a plugin
    // added belongs in the companion, so the main table gets only the shared fields and the
    // companion is brought up to the rest; added to the main table, it would leave the companion a
    // column short while every write splits the value into it.
    const perLanguage = storesPerLanguage(before);
    const companionStatus = publishesPerLanguage(before);
    try {
      await ctx.addMissingColumnsForFields(
        ctx.adapter,
        ctx.logger,
        before.tableName,
        mainTableFields(before, fields),
        { timestamps: true, builtBy: args.builtBy }
      );
      if (perLanguage) {
        await addMissingCompanionColumns(ctx, {
          builtBy: args.builtBy,
          // The kind its seed records are kept under: a component's are a field group's.
          kind: (args.kind === "component"
            ? "fieldGroup"
            : args.kind) as I18nTransitionKind,
          slug: ent.slug,
          tableName: before.tableName,
          fields,
          status: companionStatus,
        });
      }
      await args.persist(ent.slug, fields);
      if (ctx.schemaRegistry) {
        ctx.schemaRegistry.registerDynamicSchema(
          before.tableName,
          await args.makeRuntime(
            before.tableName,
            fields,
            before.status,
            perLanguage
          )
        );
        if (perLanguage) {
          const { buildCompanionRuntimeTable } = await import(
            "../../domains/i18n/runtime/companion-registration"
          );
          const companion = buildCompanionRuntimeTable({
            slug: ent.slug,
            tableName: before.tableName,
            fields: fields as { name: string; type: string }[],
            dialect: ctx.dialect,
            builtBy: args.builtBy,
            localized: true,
            status: companionStatus,
          });
          if (companion) {
            ctx.schemaRegistry.registerDynamicSchema(
              companion.companionTableName,
              companion.table
            );
          }
        }
      }
      ctx.materialized.add(`${args.kind}:${ent.slug}`);
    } catch (err) {
      // Described whole: a refused column's table, name and reason are in the error's log fields
      // (`ColumnsNotAddedError`), not its message.
      ctx.logger.warn?.(
        `[plugins] Failed to materialize plugin fields onto Builder ${args.kind} "${ent.slug}": ${describeError(
          err,
          { context: false }
        )}. Skipping; will retry next boot.`
      );
    }
  }
}

/**
 * Bring an existing companion up to the translatable fields of a Builder entity, additively.
 * Throws what the reconcile reported, so the entity is skipped (and retried next boot) rather than
 * persisted with a field its companion cannot hold.
 */
async function addMissingCompanionColumns(
  ctx: MaterializeContext,
  entity: {
    builtBy: ColumnOrigin;
    /** The entity's kind, which names its seed records. */
    kind: I18nTransitionKind;
    slug: string;
    tableName: string;
    fields: FieldConfig[];
    status: boolean;
  }
): Promise<void> {
  const [
    { ensureCompanionTable, reconcileCompanionColumns },
    { resolveTransitionStore },
  ] = await Promise.all([
    import("../../domains/i18n/runtime/companion-io"),
    import("../../domains/i18n/migration/transition-recorder"),
  ]);
  let failure: unknown;
  // An entity whose every field was shared has no companion yet, and the reconcile below only
  // brings an existing one up: the first translatable field a plugin adds creates it here.
  await ensureCompanionTable(
    ctx.adapter,
    {
      builtBy: entity.builtBy,
      slug: entity.slug,
      tableName: entity.tableName,
      fields: entity.fields as { name: string; type: string }[],
      dialect: ctx.dialect,
      status: entity.status,
    },
    error => {
      failure = error;
    }
  );
  if (failure !== undefined) {
    throw NextlyError.internal({
      ...(failure instanceof Error ? { cause: failure } : {}),
      logContext: {
        reason: "builder-companion-create-failed",
        slug: entity.slug,
      },
    });
  }
  // What the reconcile reports, kept apart from the create's: the create's failure has already been
  // thrown above, so a check of it here would always read nothing.
  let reconcileFailure: unknown;
  const inStep = await reconcileCompanionColumns(
    ctx.adapter,
    {
      builtBy: entity.builtBy,
      slug: entity.slug,
      tableName: entity.tableName,
      fields: entity.fields as { name: string; type: string }[],
      dialect: ctx.dialect,
      status: entity.status,
      // Seeded as every start's reconcile seeds it: a translations column added here for a value
      // already on the main row (a field inside a group with no name, stored there by an earlier
      // release) takes it as the default language's, its seed recorded owed until it lands.
      defaultLocale: ctx.defaultLocale,
      kind: entity.kind,
      transitionStore: await resolveTransitionStore(ctx.adapter),
    },
    error => {
      reconcileFailure = error;
    }
  );
  if (inStep) {
    // Its per-language unique indexes once its columns are in step, as the
    // development reload makes them: a plugin's unique translatable field is
    // enforced in each language.
    const { reconcileCompanionUniquesAtStart } = await import(
      "../../domains/i18n/runtime/companion-unique-reconcile"
    );
    await reconcileCompanionUniquesAtStart(
      ctx.adapter,
      {
        builtBy: entity.builtBy,
        slug: entity.slug,
        tableName: entity.tableName,
        fields: entity.fields as { name: string; type: string }[],
      },
      message => ctx.logger.warn?.(message)
    );
    return;
  }
  throw NextlyError.internal({
    ...(reconcileFailure instanceof Error ? { cause: reconcileFailure } : {}),
    logContext: {
      reason: "builder-companion-columns-failed",
      slug: entity.slug,
    },
  });
}

/** Add, persist and register the plugin fields merged onto Builder entities. */
async function materializeBuilderChanges(
  args: MaterializeBuilderArgs
): Promise<void> {
  const { addMissingColumnsForFields } = await import(
    "../../domains/schema/utils/missing-columns"
  );
  const { generateRuntimeSchema } = await import(
    "../../domains/schema/services/runtime-schema-generator"
  );
  const ctx: MaterializeContext = {
    adapter: args.adapter,
    logger: args.logger,
    schemaRegistry: args.schemaRegistry,
    dialect: args.dialect,
    materialized: args.materialized,
    defaultLocale: args.defaultLocale,
    addMissingColumnsForFields,
  };

  // Collections + singles share the standard runtime-schema generator.
  const runtimeTable = (
    tableName: string,
    fields: FieldConfig[],
    status: boolean,
    localized: boolean
  ) =>
    generateRuntimeSchema(
      tableName,
      fields as unknown as FieldDefinition[],
      args.dialect,
      { status, localized }
    ).table;

  if (args.changed.collections.length > 0) {
    await materializeBuilderCollections(ctx, args, runtimeTable);
  }
  if (args.changed.singles.length > 0) {
    await materializeBuilderSingles(ctx, args, runtimeTable);
  }
  if (args.changed.components.length > 0) {
    await materializeBuilderComponents(ctx, args);
  }
}

/** Builder collections' share of `materializeBuilderChanges`. */
async function materializeBuilderCollections(
  ctx: MaterializeContext,
  args: MaterializeBuilderArgs,
  runtimeTable: MaterializeKindArgs["makeRuntime"]
): Promise<void> {
  const { DynamicCollectionRegistryService } = await import(
    "../../domains/dynamic-collections/services/dynamic-collection-registry-service"
  );
  const reg = new DynamicCollectionRegistryService(args.adapter, args.logger);
  await materializeBuilderKind(ctx, {
    builtBy: "collection",
    kind: "collection",
    changed: args.changed.collections,
    loaded: args.builderEntities.collections,
    persist: (slug, fields) =>
      reg.updateCollectionMetadata(slug, {
        fields: fields as unknown as FieldDefinition[],
      }),
    makeRuntime: runtimeTable,
  });
}

/** Builder singles' share of `materializeBuilderChanges`. */
async function materializeBuilderSingles(
  ctx: MaterializeContext,
  args: MaterializeBuilderArgs,
  runtimeTable: MaterializeKindArgs["makeRuntime"]
): Promise<void> {
  const { SingleRegistryService } = await import(
    "../../domains/singles/services/single-registry-service"
  );
  const reg = new SingleRegistryService(args.adapter, args.logger);
  await materializeBuilderKind(ctx, {
    builtBy: "collection",
    kind: "single",
    changed: args.changed.singles,
    loaded: args.builderEntities.singles,
    persist: (slug, fields) => reg.updateSingle(slug, { fields: fields }),
    makeRuntime: runtimeTable,
  });
}

/** Builder field groups' share of `materializeBuilderChanges`. */
async function materializeBuilderComponents(
  ctx: MaterializeContext,
  args: MaterializeBuilderArgs
): Promise<void> {
  const { adapter } = args;
  const { FieldGroupRegistryService } = await import(
    "../../domains/field-groups/services/field-group-registry-service"
  );
  const { FieldGroupSchemaService } = await import(
    "../../domains/field-groups/services/field-group-schema-service"
  );
  const reg = new FieldGroupRegistryService(adapter, args.logger);
  const compSchema = new FieldGroupSchemaService(args.dialect);
  const { withSchemaChangeExcluded } = await import(
    "../../domains/schema/services/schema-change-exclusion"
  );
  // 🔴 A storage migration held out for the whole materialisation, not for each write.
  //
  // This is the code-first sync: it reaches the registry directly rather than through the
  // metadata service, so there is no service depth for it to inherit the exclusion from, and
  // the pass itself is the depth where its reads and its writes meet. Taking it per component
  // would leave a migration free to rename the registry between two of them, so the second
  // half of one sync would describe storage the first half no longer names.
  //
  // `issuesDdl: false`: this writes definition rows and generates runtime schema in memory —
  // it creates and alters nothing. A path that only writes a row must not create the lock
  // table, because creating a table is DDL and a deployment whose role holds DML but not DDL
  // would start failing a boot that used to succeed.
  await withSchemaChangeExcluded(
    {
      adapter,
      logger: args.logger,
      label: "materialise code-first field groups",
      issuesDdl: false,
    },
    () =>
      materializeBuilderKind(ctx, {
        builtBy: "fieldGroup",
        kind: "component",
        changed: args.changed.components,
        loaded: args.builderEntities.components,
        persist: (slug, fields) =>
          reg.updateComponent(slug, { fields: fields }),
        makeRuntime: async (tableName, fields, _status, localized) => {
          // The discriminator and the columns the table holds, from one catalog read: a field
          // inside a group with no name whose column the table lacks yet is left out
          // (`RuntimeSchemaOptions.heldColumns`).
          const held = (await resolveTableColumns(adapter, [tableName])).get(
            tableName
          );
          return compSchema.generateRuntimeSchema(tableName, fields, {
            localized,
            typeColumn: held?.typeColumn ?? STORAGE_FORMAT.columns.type,
            heldColumns: held?.columns,
          });
        },
      })
  );
}

/**
 * Settle the relation and permission targets the config could not answer,
 * now that the Builder's slugs are known.
 */
function finalizeBuilderTargets(
  args: BuilderReconcileArgs,
  builderEntities: BuilderEntities
): void {
  const builderCollectionSlugs = new Set(
    builderEntities.collections.map(c => c.slug)
  );
  finalizeRelationTargets(args.unresolvedRelations, builderCollectionSlugs, {
    strict: isStrictPluginTargets(args.transformedConfig),
    logger: args.logger,
  });

  // Settled here, where both halves of the question are answerable, and
  // before any service is registered or any route installed — so a refusal
  // stops the boot rather than being discovered by a request.
  finalizePermissionTargets(
    args.unresolvedPermissions,
    builderEntitySlugsOf(builderEntities),
    {
      allowOverride: allowsPluginPermissionOverride(args.transformedConfig),
      logger: args.logger,
    }
  );
}

/** The slugs of the Builder's collections and Singles, the entities a permission can name. */
function builderEntitySlugsOf(builderEntities: BuilderEntities): string[] {
  return [
    ...builderEntities.collections.map(collection => collection.slug),
    ...builderEntities.singles.map(single => single.slug),
  ];
}

/**
 * Each attached workflow, with its definition hash and the configuration file
 * that registers it, refusing the boot when an attachment cannot keep drafts.
 * Reads only: a component the configuration defines is judged as written,
 * before the sync stores it; a Builder component the reconcile is about to
 * change, with the fields it is about to store; and any other from the
 * registry.
 */
export async function judgeWorkflows(
  transformedConfig: NextlyServiceConfig,
  changedBuilderComponents: ReadonlyArray<ReconciledBuilderEntity>,
  builder: {
    collections: BuilderWorkflowTarget[];
    singles: BuilderWorkflowTarget[];
    /** The configuration as code still owns it: the code's side of the judgement. */
    code: NextlyServiceConfig;
    unread: readonly string[];
  },
  logger: Logger
): Promise<WorkflowJudgement> {
  // Whether such a component is translated is the stored row's: the
  // reconcile changes its fields only.
  const builderComponents = await Promise.all(
    changedBuilderComponents.map(async component => {
      const stored = await container
        .get<FieldGroupRegistryService>("fieldGroupRegistryService")
        .getComponentBySlug(component.slug);
      return {
        slug: component.slug,
        fields: component.fields ?? [],
        localized: stored?.localized === true,
      };
    })
  );
  const judgement = await judgeWorkflowAttachments(
    builder.code,
    await bootConfigPath(),
    {
      components: [
        ...(transformedConfig.fieldGroups ?? []),
        ...builderComponents,
      ],
    },
    { collections: builder.collections, singles: builder.singles }
  );
  if (builder.unread.length > 0) judgement.builderRowsUnread = builder.unread;
  // A Builder entity whose workflow cannot be used starts without one: said in the start-up log,
  // and kept for the admin to read once the judgement is published.
  const definitionFile =
    transformedConfig.db?.uiSchemaFile ?? DEFAULT_DB_CONFIG.uiSchemaFile;
  for (const fallback of judgement.fallbacks) {
    logger.warn?.(workflowFallbackWarning(fallback, definitionFile));
  }
  return judgement;
}

/**
 * The `nextly.config.ts` this boot was configured from, as the loader finds
 * it, or `null` when it cannot be found. The path is shown in Settings beside
 * each workflow and decides nothing, so a boot whose config file cannot be
 * located (an app that passes its config directly, a bundle without the
 * file) records none rather than failing.
 */
async function bootConfigPath(): Promise<string | null> {
  try {
    // Loaded here, not at the top: the config loader reaches back into this
    // module's graph.
    const { findNextlyConfig } = await import("../../cli/utils/config-loader");
    return findNextlyConfig(process.cwd()) ?? null;
  } catch {
    return null;
  }
}
