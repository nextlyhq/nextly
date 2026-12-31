import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import type { FieldConfig } from "../../../collections/fields/types";
import type { CollectionRelationshipService } from "../../../services/collections/collection-relationship-service";
import type { FieldGroupRegistryService } from "../../../services/field-groups/field-group-registry-service";
import type { Logger } from "../../../shared/types";
import type { LocalizationSource } from "../../i18n/localization-source";
import { storesPerLanguage } from "../../i18n/per-language-storage";
import {
  refusalAfterFollowing,
  refusingMovedStorage,
} from "../migration/moved-storage";

import {
  FieldGroupMutationService,
  type SaveComponentDataParams,
  type DeleteComponentDataParams,
  type RestoreTargetParams,
} from "./field-group-mutation-service";
import {
  FieldGroupQueryService,
  type InstanceTables,
  type PopulateComponentDataParams,
  type PopulateComponentDataManyParams,
} from "./field-group-query-service";
import { translatedFieldNames } from "./translated-field-names";

export type {
  SaveComponentDataParams,
  DeleteComponentDataParams,
  PopulateComponentDataParams,
  PopulateComponentDataManyParams,
};

export class FieldGroupDataService {
  private readonly queryService: FieldGroupQueryService;
  private readonly mutationService: FieldGroupMutationService;

  constructor(
    private readonly adapter: DrizzleAdapter,
    logger: Logger,
    private readonly registryService: FieldGroupRegistryService,
    relationshipService?: CollectionRelationshipService,
    // i18n: threaded to the query/mutation services so a localized embedded component
    // resolves/writes its translatable fields via `comp_<slug>_locales` per language.
    localization?: LocalizationSource,
    // The registered tables, so instances are read with their translations in one statement.
    tables?: InstanceTables
  ) {
    this.queryService = new FieldGroupQueryService(
      adapter,
      logger,
      registryService,
      relationshipService,
      localization,
      tables
    );
    this.mutationService = new FieldGroupMutationService(
      adapter,
      logger,
      registryService,
      localization
    );
  }

  /**
   * The component's own field definitions, resolved from the registry so
   * Schema-Builder components (which exist only in the database) are covered as
   * well as config-defined ones. Callers that must reason about fields nested
   * inside a component reference use this rather than reaching for the registry
   * directly. Returns null when the component is unknown.
   *
   * `executor` is forwarded so a caller already inside a write transaction can
   * read on that transaction's connection. Without it the lookup takes a
   * second pooled connection while the transaction still holds its own, which
   * stalls against a small pool.
   */
  async getComponentFields(
    slug: string,
    executor?: unknown
  ): Promise<FieldConfig[] | null> {
    return (await this.getComponentDefinition(slug, executor))?.fields ?? null;
  }

  /**
   * The columns of every stored field group whose names are not their fields' own, or undefined
   * where they are not known without a read of their own; see
   * `FieldGroupRegistryService.getColumnsNamedApart`.
   */
  getColumnsNamedApart(): Promise<readonly string[] | undefined> {
    return this.registryService.getColumnsNamedApart();
  }

  /**
   * The component's own definition, from one registry read: whether it is
   * localized, and its fields. {@link getComponentFields} and
   * {@link isComponentLocalized} are derived from it, so a caller needing
   * both reads the registry once. Returns null when the component is unknown.
   */
  async getComponentDefinition(
    slug: string,
    executor?: unknown
  ): Promise<{ localized: boolean; fields: FieldConfig[] } | null> {
    const record = await this.registryService.getComponentBySlug(
      slug,
      executor
    );
    if (!record) return null;
    return { localized: record.localized === true, fields: record.fields };
  }

  /**
   * Whether the component's OWN definition is localized — i.e. its translatable
   * field values route to the per-locale companion (`comp_<slug>_locales`)
   * table. Mirrors the storage gate in the component mutation service
   * (`meta.localized !== true` keeps all data on the shared main table
   * regardless of inner field types), so a caller can tell a per-locale
   * component write apart from a shared one without re-deriving it from the
   * inner field types.
   */
  async isComponentLocalized(
    slug: string,
    executor?: unknown
  ): Promise<boolean> {
    // Where its values are stored, as the mutation service writes them: per language when the
    // component is translatable or the site keeps every translatable value so.
    return storesPerLanguage(await this.getComponentDefinition(slug, executor));
  }

  /**
   * The names of the component's fields kept per language (`translatedFieldNames`), from one
   * registry read; none where it keeps every value on its shared row, or is unknown.
   */
  async getTranslatedFieldNames(
    slug: string,
    executor?: unknown
  ): Promise<ReadonlySet<string> | undefined> {
    const record = await this.registryService.getComponentBySlug(
      slug,
      executor
    );
    return record
      ? translatedFieldNames(record, this.adapter.dialect)
      : undefined;
  }

  /**
   * The component's physical table name as recorded in the registry.
   *
   * Callers that need to address a component's storage directly (a filter
   * subquery, for instance) must go through this rather than re-deriving the
   * name: a row written before names resolved canonically can still point at a
   * table the slug does not reconstruct. Returns null when the component is
   * unknown.
   */
  async getComponentTableName(
    slug: string,
    executor?: unknown
  ): Promise<string | null> {
    const record = await this.registryService.getComponentBySlug(
      slug,
      executor
    );
    return record?.tableName ?? null;
  }

  /**
   * A read of field groups, refused to be retried when it runs on a write's transaction and meets
   * storage the migration moved (`refusingMovedStorage`). Every read is made through it: a write
   * reads the groups it holds before it writes them, and afterwards for what it records.
   */
  private guarded<T>(executor: unknown, work: () => Promise<T>): Promise<T> {
    return refusingMovedStorage({
      adapter: this.adapter,
      rows: this.registryService,
      executor,
      work,
    });
  }

  /**
   * Whether a read that failed with `error` met field-group storage the migration moved, followed by
   * now, so the same read made again finds it. For a read that addresses a group's table itself, as
   * one filtered on a group's field does. Never on a transaction, where the write that owns it
   * decides.
   */
  async followedMove(error: unknown): Promise<boolean> {
    if (this.adapter.transactionOpenInFlow()) return false;
    const refusal = await refusalAfterFollowing({
      adapter: this.adapter,
      rows: this.registryService,
      error,
    });
    return refusal !== undefined;
  }

  setRelationshipService(service: CollectionRelationshipService): void {
    this.queryService.setRelationshipService(service);
  }

  saveComponentData(params: SaveComponentDataParams): Promise<void> {
    return this.mutationService.saveComponentData(params);
  }

  saveComponentDataInTransaction(
    tx: TransactionContext,
    params: SaveComponentDataParams
  ): Promise<void> {
    return this.mutationService.saveComponentDataInTransaction(tx, params);
  }

  /**
   * Judge component values as {@link saveComponentDataInTransaction} would,
   * writing nothing. See
   * {@link FieldGroupMutationService.validateComponentDataInTransaction}.
   */
  validateComponentDataInTransaction(
    tx: TransactionContext,
    params: SaveComponentDataParams
  ): Promise<void> {
    return this.mutationService.validateComponentDataInTransaction(tx, params);
  }

  /**
   * Verify every localized field group in a payload can be written, BEFORE the caller opens its
   * transaction. See {@link FieldGroupMutationService.assertLocalizedFieldGroupsWritable} — this
   * cannot run inside the transaction without risking pool starvation, and answering it first
   * keeps a refusal exactly as raised.
   *
   * Not optional bookkeeping: it is also what resolves each field group's readiness, which the
   * in-transaction write then reads. Skipping it leaves the write with no way to learn whether a
   * companion exists short of probing for one, which aborts the transaction on PostgreSQL when it
   * does not. `parentId` and `parentTable` name the stored entity a write updates, so the removals
   * it would make are discovered here too, on the pool, while a probe may still run; the
   * companions of those found not there yet are answered, for the write in the transaction
   * (`SaveComponentDataParams.preMigrationCompanions`).
   */
  assertLocalizedFieldGroupsWritable(
    params: Pick<SaveComponentDataParams, "fields" | "data" | "locale"> &
      Partial<Pick<SaveComponentDataParams, "parentId" | "parentTable">>
  ): Promise<ReadonlySet<string>> {
    return this.mutationService.assertLocalizedFieldGroupsWritable(params);
  }

  deleteComponentData(params: DeleteComponentDataParams): Promise<void> {
    return this.mutationService.deleteComponentData(params);
  }

  deleteComponentDataInTransaction(
    tx: TransactionContext,
    params: DeleteComponentDataParams
  ): Promise<void> {
    return this.mutationService.deleteComponentDataInTransaction(tx, params);
  }

  /**
   * Ready a document's field groups for a restore to write its own over them
   * in place. See
   * {@link FieldGroupMutationService.clearRestoreTargetInTransaction}.
   */
  clearRestoreTargetInTransaction(
    tx: TransactionContext,
    params: RestoreTargetParams
  ): Promise<void> {
    return this.mutationService.clearRestoreTargetInTransaction(tx, params);
  }

  populateComponentData(
    params: PopulateComponentDataParams
  ): Promise<Record<string, unknown>> {
    return this.guarded(params.executor, () =>
      this.queryService.populateComponentData(params)
    );
  }

  populateComponentDataMany(
    params: PopulateComponentDataManyParams
  ): Promise<Record<string, unknown>[]> {
    return this.guarded(params.executor, () =>
      this.queryService.populateComponentDataMany(params)
    );
  }

  /**
   * A read of every language: each entry's field groups in every language beside it
   * (`_allLocales`); see `FieldGroupQueryService.populateComponentDataBesideEntries`.
   */
  populateComponentDataBesideEntries(
    params: Parameters<
      FieldGroupQueryService["populateComponentDataBesideEntries"]
    >[0]
  ): Promise<void> {
    return this.guarded(params.executor, () =>
      this.queryService.populateComponentDataBesideEntries(params)
    );
  }

  /**
   * One entry's component data in several languages at once, each component
   * table read once for them all; see
   * `FieldGroupQueryService.populateComponentDataByLanguage`.
   */
  // Reached through the component-subtree reader's optional dependency, which
  // the dead-code gate cannot trace to the class.
  // fallow-ignore-next-line unused-class-member
  populateComponentDataByLanguage(
    params: Parameters<
      FieldGroupQueryService["populateComponentDataByLanguage"]
    >[0]
  ): Promise<Record<string, unknown>[]> {
    return this.guarded(params.executor, () =>
      this.queryService.populateComponentDataByLanguage(params)
    );
  }
}
