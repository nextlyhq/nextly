/**
 * Schema changes for a Single, owned in one place with the registry write they belong to.
 *
 * ## Why this exists
 *
 * A Single's table used to be created by the request handler: the handler generated the DDL, ran
 * it, and then wrote the registry row. That split is why a lock cannot cover the pair — a lock
 * taken inside the registry service is acquired after the tables have already changed. Collections
 * already avoid this by owning both halves in one method; this is the same shape for Singles.
 *
 * ## What it guarantees, and what it does not
 *
 * **NOT atomic, and not yet recoverable.** MySQL commits DDL implicitly, so a table change and a
 * row write cannot be made atomic there by any ordering or any transaction. The migration engine
 * reached the same conclusion and says so in `field-groups/migration/steps.ts` — "sequenced with
 * repair rather than atomic, and every half idempotent to make that repair possible". Promising
 * atomicity would be a promise that silently does not hold on one of the three supported databases.
 *
 * ## The write order, and what it costs
 *
 * The DDL runs first and the registry row is written last, carrying the outcome the apply reached.
 * Two consequences follow, and both are real:
 *
 * - A crash between the DDL and the row leaves a table nothing has any record of, findable only by
 *   guessing at table names. A retry of the create reclaims that ground rather than building over
 *   it: a table already standing at the create's table name is dropped when empty and refused when
 *   it holds rows, never silently adopted (`resetOrphanStorage`).
 * - A DDL that FAILS still writes its row, recording `failed`. That row owns the slug, and the
 *   create path refuses a slug that is already owned, so a failed create cannot be retried through
 *   the same path until the row is removed.
 *
 * Writing the intent first would trade the first cost for a worse one. A row persisted before the
 * table is touched owns the slug from that moment, and nothing here can yet finish or discard an
 * interrupted attempt, so a create killed mid-flight would block every retry rather than leaving a
 * table that at least harms nobody. The two halves have to arrive together: the ordering changes
 * when a recovery path exists to release what an interrupted attempt claimed.
 *
 * `SingleRegistryService.getPendingMigrations()` is the query such a path would use. It has no
 * callers, because nothing on this path ever leaves a row in `pending` except an app with no
 * adapter registered at all.
 *
 * 🔴 Everything that can REJECT a create runs before `createSingle` is called, so a rejected
 * request neither creates a table nor writes a row: field validation, the reserved-slug check, the
 * table-name conflict check and the global resource slug guard all belong to the caller.
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import type { FieldConfig } from "@nextly/collections";

import { assertTopLevelFieldsNamed } from "../../../api/fields-payload";
import { toDbError } from "../../../database/errors";
import { NextlyError } from "../../../errors";
import { bumpSchemaVersion } from "../../../route-handler/schema-version";
import type { UiSchemaEntity } from "../../../schemas/_zod/ui-schema";
import type { FieldDefinition } from "../../../schemas/dynamic-collections";
import type {
  DynamicSingleInsert,
  DynamicSingleRecord,
  SingleMigrationStatus,
} from "../../../schemas/dynamic-singles/types";
import { assertGlobalResourceSlugAvailable } from "../../../services/lib/resource-slug-guard";
import { assertAddressAllowed } from "../../../shared/address-rule";
import { addressableFields } from "../../../shared/addressable-fields";
import type { Logger } from "../../../shared/types";
import type { TeardownAdapter } from "../../collections/services/teardown-adapter-in-transaction";
import type { DynamicCollectionSchemaService } from "../../dynamic-collections/services/dynamic-collection-schema-service";
import { saveTables } from "../../dynamic-collections/services/save-tables";
import { judgeFieldGroupCopies } from "../../field-groups/field-group-fields-read-only";
import { fieldGroupSlugList } from "../../field-groups/storage/field-group-field-type";
import {
  appLanguageOrder,
  appLocalization,
} from "../../i18n/configured-locales";
import {
  archiveFieldsLeavingTranslation,
  fieldsLeavingTranslationUnder,
  refuseTranslationMovesLosingDefinition,
} from "../../i18n/migration/archive-preflight";
import {
  leavingFieldConstraints,
  withoutLeavingConstraints,
} from "../../i18n/migration/field-leaves-translation-rules";
import { refuseUnindexableTranslatedUnique } from "../../i18n/migration/translated-unique-preconditions";
import {
  publishesPerLanguage,
  storesPerLanguage,
  translationLayoutChange,
  type TranslationLayoutChange,
} from "../../i18n/per-language-storage";
import { assertLanguageStatesAgreeWithEntry } from "../../i18n/runtime/language-states-agree";
import type {
  BuilderSaveSetup,
  CollectionSave,
  CollectionSaveDeps,
} from "../../schema/builder-save/collection-save";
import { entitySaveDeps } from "../../schema/builder-save/entity-save-deps";
import type { PendingCreateJournal } from "../../schema/builder-save/file-road-journal";
import { entityRelations } from "../../schema/builder-save/single-relations";
import { singleEntity } from "../../schema/builder-save/stored-entity";
import {
  declinedRename,
  refuseUnansweredRename,
} from "../../schema/field-rename-answers";
import {
  sharedCompanionsOf,
  sharedTablesOf,
  type SharedTables,
} from "../../schema/ownership/shared-companions";
import { refuseRenamedFieldOntoTakenColumn } from "../../schema/rename-target";
import { writeRegistryRowsWith } from "../../schema/schema-version";
import {
  applyMigrationStatements,
  applyMigrationWhole,
  applyStatementsInTries,
  type BusyTableWait,
} from "../../schema/services/apply-migration-statements";
import { withSchemaChangeExcluded } from "../../schema/services/schema-change-exclusion";
import { calculateSchemaHash } from "../../schema/services/schema-hash";
import type { SqliteTypeChange } from "../../schema/services/sqlite-nullability-rebuild";
import { assertNoNewSiblingClashes } from "../../schema/sibling-fields";

import type { ReconcileSingleCompanionArgs } from "./reconcile-single-companion";
import { singleTableFamiliesCollide } from "./resolve-single-table-name";
import type {
  SingleRegistryService,
  UnregisteredSingleRow,
} from "./single-registry-service";

/**
 * The Builder save writer, loaded where a save runs: it brings the migration
 * generator and runner, which a read, or a save with no writer set up, never
 * needs.
 */
const loadEntitySave = () => import("../../schema/builder-save/entity-save");
const loadCollectionSave = () =>
  import("../../schema/builder-save/collection-save");
const loadFileRoadJournal = () =>
  import("../../schema/builder-save/file-road-journal");

/** How a create's statements ended: its status, and the reason it failed where it did. */
interface CreateApplied {
  status: SingleMigrationStatus;
  problem?: string;
}

/**
 * 🔴 The schema generators, the runtime-schema builder and the companion reconcile are loaded on
 * demand, NOT at the top of this file.
 *
 * This service is registered in the DI container, and the registration module is imported during
 * boot by anything that touches the container. A static import here would pull the whole schema and
 * i18n machinery into that graph for every consumer, including every process that never creates a
 * Single. `di/register.ts` avoids exactly this with 37 `await import()` calls covering these same
 * three modules, and a static import from a registration module quietly undoes that work — measured
 * at +41% on the package's own test suite, enough to push its slowest files past their timeout.
 *
 * The cost of loading them here is paid once, on a path that is already writing DDL to a database.
 */

/**
 * The registry row to create, minus the one field this service owns.
 *
 * Deliberately the registry's own insert type rather than a hand-listed subset: a bespoke input
 * shape silently drops whatever it forgets, and the fields most easily forgotten here (version
 * retention, revalidation, webhook recording) are the ones whose absence is invisible until a
 * user notices a switch reading as off.
 */
export type CreateSingleInput = Omit<DynamicSingleInsert, "migrationStatus">;

/** What the caller gets back: the row, and how far the schema change actually got. */
export interface CreateSingleResult {
  record: DynamicSingleRecord;
  migrationStatus: SingleMigrationStatus;
}

/**
 * The rendered DDL plus what the table must look like once it has run.
 *
 * Produced before anything is persisted, so the generator's own validation rejects a bad request
 * while there is still nothing to clean up.
 */
interface CreateDdlPlan {
  migrationSQL: string;
  fields: FieldDefinition[];
  isLocalized: boolean;
  hasStatus: boolean;
}

/**
 * The resolver the adapter uses to answer table lookups.
 *
 * Registering a freshly created table with it is what lets the very next read resolve without a
 * server restart. Declared structurally because the adapter holds it as a protected member; this
 * names the one method used rather than reaching in untyped.
 */
interface DynamicSchemaResolver {
  registerDynamicSchema?: (name: string, table: unknown) => void;
  /**
   * Forget the table, so the next lookup rebuilds it.
   *
   * Optional because a caller may hold a resolver older than the method. Where it is absent the
   * failure path leaves the previous registration alone, which is what this code did before.
   */
  retractDynamicSchema?: (name: string) => void;
}

/**
 * A schema change to an existing Single, with everything the caller has already decided.
 *
 * The caller owns every rejection: the locked-single check, the field-payload validation, the
 * retention-without-toggle rejection and the localization-config gate all run before this is
 * built. What arrives here is a change that is allowed to proceed.
 *
 * The two flag pairs are passed rather than derived because only the caller can tell them apart.
 * `hasStatus`/`isLocalized` are what the single is being saved AS, `wasStatus`/`wasLocalized` what
 * it currently IS, and an undefined toggle in the request body means "leave alone" — which reads
 * as the previous value, not as `false`.
 */
export interface UpdateSingleSchemaInput {
  slug: string;
  existing: DynamicSingleRecord;
  /**
   * The registry columns to write, minus `migrationStatus`, which this service owns.
   *
   * Passed through rather than rebuilt: the caller has already normalised the version-retention,
   * revalidation and webhook toggles into the resolved configs the runtime readers test, and
   * re-deriving them here would be a second implementation of that normalisation.
   */
  updateData: Record<string, unknown>;
  /** The new field list, or undefined when the save changes only flags. */
  fields?: FieldDefinition[];
  /**
   * The registry columns that are settled from the Single as stored: called with the row re-read
   * under the schema lock, before anything is planned or written, and answering the columns to
   * write over `updateData`. A Builder save's version history and workflow judgement
   * (`settleBuilderSave`) run here, so they start from the row the write replaces, never from one
   * read before the lock that another save has since changed. It may refuse the save by throwing.
   */
  settle?: (current: DynamicSingleRecord) => Promise<Record<string, unknown>>;
  isLocalized: boolean;
  wasLocalized: boolean;
  /**
   * Whether the request SET the Internationalization toggle, as opposed to leaving it alone.
   *
   * The mirror of {@link UpdateSingleSchemaInput.statusRequested}, and required for the same
   * reason: `isLocalized` falls back to the value the CALLER read, so once this service re-reads
   * the record it cannot tell "the user asked for localized: false" from "the user said nothing and
   * the caller filled in what it saw". Only the first should survive a refresh.
   */
  localizedRequested: boolean;
  hasStatus: boolean;
  wasStatus: boolean;
  /**
   * Whether the request SET the Draft/Published toggle, as opposed to leaving it alone.
   *
   * Not derivable from `hasStatus !== wasStatus`: saving the toggle at the value it already holds
   * is a request that reaches the companion, because provisioning is idempotent and a single whose
   * companion `_status` never got created is repaired by exactly that save. Collapsing the two
   * would turn the repair into a no-op.
   */
  statusRequested: boolean;
  /**
   * Where the Single's translatable values live and how each language publishes, before and after
   * this save (`translationLayoutChange`), derived inside the exclusion. Absent in the caller's
   * input. With it, `isLocalized`/`wasLocalized` above say where the values are stored.
   */
  layout?: TranslationLayoutChange;
}

/** The updated row, and the status the caller reports back to the user. */
export interface UpdateSingleSchemaResult {
  record: DynamicSingleRecord;
  migrationStatus: SingleMigrationStatus;
  /**
   * The Required and Unique settings of fields leaving translation that the database refused, so
   * the fields were recorded without them; empty when they were applied or none was asked for.
   */
  refusedSettings: { field: string; setting: "required" | "unique" }[];
  /**
   * Where this save's migration failed past its main change (`migrationStatus` "failed", its row
   * kept so a retry has one describing the table): why, as the admin is told it, and the migration
   * files the writer kept, recorded applied nowhere, in run order; empty where none was kept. `next`
   * says what to do where none was kept and saving again would not help.
   */
  failure?: {
    reason: string;
    keptFiles: string[];
    /** Of `keptFiles`, the one a resolve checks against the database (the writer's `checked`). */
    checked?: string | null;
    next?: string;
  };
}

/** One Required or Unique setting of a field leaving translation, and the SQL that undoes it. */
interface LeavingSettingStep {
  field: string;
  setting: "required" | "unique";
  forward: string;
  inverse: string;
  /**
   * On SQLite, the nullability `forward` can't express: column → true for NOT NULL. Applied by
   * rebuilding the table after `forward` runs.
   */
  sqliteNullability: ReadonlyMap<string, boolean>;
}

/**
 * `fields` without the settings `refused` names, each field keeping any other: the list a Single's
 * save records when the database refused those settings, as the table then holds the fields.
 */
function withoutRefusedSettings<F extends { name: string }>(
  fields: readonly F[],
  refused: readonly Pick<LeavingSettingStep, "field" | "setting">[]
): F[] {
  return fields.map(f =>
    refused
      .filter(r => r.field === f.name)
      .reduce<F>((field, r) => ({ ...field, [r.setting]: false }), f)
  );
}

/**
 * The registry columns an update writes, as the row recorded them before it: what puts the row
 * back when the update's change landed but its files could not be recorded applied. A column the
 * row held no value in is written empty, so no requested value stays behind.
 */
function recordedRowOf(
  input: UpdateSingleSchemaInput
): Partial<DynamicSingleInsert> {
  const existing = input.existing as unknown as Record<string, unknown>;
  return Object.fromEntries(
    [...Object.keys(input.updateData), "migrationStatus"].map(key => [
      key,
      existing[key] ?? null,
    ])
  );
}

/**
 * A migration that failed past its main change: the writer kept its files, recorded applied
 * nowhere, in development as outside it, and `result` names them, so the admin is told which.
 */
function noteKeptFiles(
  result: UpdateSingleSchemaResult | undefined,
  written:
    | { files: readonly string[]; applied: boolean; checked?: string | null }
    | undefined
): void {
  if (result?.failure && written?.applied === false) {
    result.failure.keptFiles = [...written.files];
    if (written.checked !== undefined) {
      result.failure.checked = written.checked;
    }
  }
}

/**
 * The schema work an update has to do, decided before any statement runs.
 *
 * One plan covers both shapes of update. A field change renders statements; a save that only flips
 * Internationalization or Draft/Published renders none but still has companion work, and modelling
 * that as an empty statement list rather than as a second execution path is what keeps the two
 * from drifting: they share one apply, one status vocabulary and one failure contract.
 */
interface UpdateDdlPlan {
  /** Statements to run. Empty for a save that changes only flags. */
  migrationSQL: string;
  /**
   * On SQLite, the nullability changes `migrationSQL` can't express (column → true for NOT NULL),
   * applied by rebuilding the table once its statements have run, in the same transaction.
   */
  sqliteNullability?: ReadonlyMap<string, boolean>;
  /**
   * On SQLite, the type changes `migrationSQL` can't express (column → the type it becomes),
   * applied by the same rebuild. The values were judged against the new type while planning.
   */
  sqliteTypes?: ReadonlyMap<string, SqliteTypeChange>;
  /** The values judged again on the rebuild's own transaction, where it changes a type. */
  sqliteTypeJudge?: (db: unknown) => Promise<void>;
  /** The field list the table holds once this plan has run. */
  fields: FieldDefinition[];
  /** The field list the table holds now. The companion reconcile diffs against it. */
  previousFields: FieldDefinition[];
  /**
   * The Required and Unique settings of fields leaving translation, one step per setting, run
   * after the companion reconcile has copied their default language's values in. `migrationSQL`
   * creates their shared columns without the settings, since every entry would otherwise hold NULL
   * or one placeholder before the copy. Empty when no such field leaves.
   */
  leavingSettings: LeavingSettingStep[];
  /**
   * Whether the statements describe the WHOLE table rather than a change to it.
   *
   * Only a plan that rebuilds the table from the desired spec re-establishes every artifact it
   * needs — the columns, the indexes, the junction tables. An ALTER describes a delta and says
   * nothing about anything it does not mention, which is why it cannot vouch for a table whose
   * create failed part way.
   */
  describesWholeTable: boolean;
  /**
   * Whether this plan owns `migration_status`.
   *
   * A field change does: the column records how far the schema change got, and an app with no
   * adapter registered leaves it `pending` for the migration runner to pick up later. A flag-only
   * save does not — with no adapter there is nothing to provision and nothing was asked of the
   * main table's schema, so the previous status is left exactly as it was rather than being
   * overwritten with a verdict about a migration that was never requested.
   */
  ownsMigrationStatus: boolean;
}

/**
 * Whether an update request can reach schema DDL at all, from the input alone.
 *
 * Two callers need this answer and they need it at different moments, which is why it is a function
 * rather than a condition written twice. `planUpdate` uses it to decide there is nothing to plan.
 * `updateSingleSchema` needs it BEFORE the exclusion is taken, to decide whether this operation may
 * create the lock table — and it cannot ask `planUpdate`, because planning reads the live table and
 * so has to happen inside the exclusion it is being consulted about.
 *
 * A save with no field change still has companion work when the single crosses the
 * Internationalization boundary, or when Draft/Published is saved on a single that is localized in
 * either state, because that toggle ADDs or DROPs the companion's own `_status`.
 *
 * Conservative in the direction that matters: it answers yes whenever DDL is possible, not only
 * when it is certain. A wrong yes costs one `CREATE TABLE IF NOT EXISTS` for the lock; a wrong no
 * would let a schema change run with no lock table to claim.
 */
/**
 * Could this request reach schema DDL at all? Answered from the request ALONE, before the refresh.
 *
 * 🔴 Deliberately a SECOND function rather than a reuse of {@link requestsSchemaWork}, because the
 * two answer different questions at different moments and the repository's one-question-one-answer
 * rule is about the same question being computed twice.
 *
 * This one decides whether the exclusion may CREATE the lock table, so it has to be settled BEFORE
 * the lock is taken — which is before the record can be re-read. It therefore cannot look at any
 * `was*` flag: those describe a state the caller sampled and another save may already have changed.
 * Asking only what the REQUEST set keeps it correct under that ignorance.
 *
 * The invariant that makes the pair safe: everything `requestsSchemaWork` calls schema work, this
 * calls possible schema work. A false here must mean no DDL under any refreshed state. A label,
 * admin, versioning, revalidation or webhook save sets none of these three and still claims no DDL
 * rights, which is what keeps a DML-only deployment able to make those edits.
 */
function mayIssueSchemaDdl(input: UpdateSingleSchemaInput): boolean {
  return (
    input.fields !== undefined ||
    input.localizedRequested ||
    input.statusRequested
  );
}

function requestsSchemaWork(input: UpdateSingleSchemaInput): boolean {
  const { fields, isLocalized, wasLocalized, statusRequested, layout } = input;
  if (fields !== undefined) return true;
  return (
    isLocalized !== wasLocalized ||
    (statusRequested && (isLocalized || wasLocalized)) ||
    // A translation toggle under the setting stores nothing elsewhere, but changes how each
    // language publishes.
    (layout !== undefined &&
      layout.isPublishedPerLanguage !== layout.wasPublishedPerLanguage)
  );
}

/**
 * One comparable spelling of a stored field list.
 *
 * Compared as JSON rather than deeply walked because both sides are the SAME stored value read
 * twice: if nothing rewrote it, the two are identical, so there is no normalisation to get wrong.
 * `undefined` and an empty list are deliberately the same answer — a row that has never held field
 * definitions and one holding none describe the same schema.
 */
function stableFieldDefinitions(fields: unknown): string {
  return JSON.stringify(fields ?? []);
}

export class SingleMetadataService {
  constructor(
    private readonly registry: SingleRegistryService,
    private readonly logger: Logger,
    /**
     * Optional on purpose, and it changes what this service does rather than whether it works.
     *
     * With no adapter registered the statements are generated and never run — the behaviour the
     * request handler had before this service existed. Demanding a connection here would turn a
     * configuration this product supports into a crash.
     */
    private readonly adapter?: DrizzleAdapter
  ) {}

  /** Where a Builder save writes its migration, when the app has one set up. */
  private builderSave?: BuilderSaveSetup;

  /**
   * Have every save here write its migration and snapshot through the
   * Builder save writer (`writeCollectionSave`), as a collection's does.
   * Set by the service registration.
   */
  setBuilderSave(setup: BuilderSaveSetup): void {
    this.builderSave = setup;
  }

  /** The writer's dependencies for a save here, when a writer is set up. */
  private saveDeps(): CollectionSaveDeps | undefined {
    return entitySaveDeps(this.builderSave, this.adapter, this.logger);
  }

  /**
   * The dialect the DDL is generated for.
   *
   * Read from the adapter that will RUN the statements, never from the schema service's own
   * default. `DB_DIALECT` is optional and falls back to `postgresql`, so an app configured with
   * only a MySQL or SQLite URL would otherwise have its table created as PostgreSQL.
   */
  private get dialect(): "postgresql" | "mysql" | "sqlite" | undefined {
    return this.adapter?.getCapabilities().dialect;
  }

  /**
   * Create a Single's table and its registry row.
   *
   * The caller has already validated the input and established that no other Single owns this
   * table name. Rejecting after this point would leave a `pending` row behind.
   */
  async createSingle(input: CreateSingleInput): Promise<CreateSingleResult> {
    // Only named fields at the top level, as a collection's API takes them: the request alone
    // decides it, so it is refused before the lock (`assertTopLevelFieldsNamed`).
    assertTopLevelFieldsNamed(input.fields ?? []);
    // 🔴 The exclusion wraps ALL THREE phases, not just the apply. A storage migration renaming
    // tables between the plan and the row write would leave this create describing storage that
    // moved underneath it, and the row is as much a part of the schema as the table is.
    const created = await withSchemaChangeExcluded(
      {
        adapter: this.adapter,
        logger: this.logger,
        label: `create single "${input.slug}"`,
        migrationsDir: this.builderSave?.migrationsDir,
        issuesDdl: true,
      },
      // The create's journal row, once its file has run, is recorded on every way out of it.
      // The workflow it names takes effect in this process, for every caller of this service, in
      // the same critical section as the write: refreshes serialize with saves, so an older one
      // never publishes over a newer save's.
      async () => {
        const { withCreateJournal } = await loadFileRoadJournal();
        const made = await withCreateJournal(journal =>
          this.createSingleExcluded(input, journal)
        );
        await workflowsFollowSave(
          { workflow: input.workflow },
          input.slug,
          made.record
        );
        return made;
      }
    );
    return created;
  }

  private async createSingleExcluded(
    input: CreateSingleInput,
    journal: PendingCreateJournal
  ): Promise<CreateSingleResult> {
    // 0. RE-ASSERT ownership, now that the exclusion is held.
    //
    // 🔴 The caller checked this outside the lock, and an HMR reload can register a code-first
    // Single onto the same table or slug in between. Without repeating it, the apply below runs
    // `CREATE TABLE IF NOT EXISTS` against a table the config now owns, reconciles its companion,
    // and rebinds the RUNTIME schema to this request's fields — and the runtime stays rebound until
    // the process restarts, even though the registry insert afterwards correctly rejects the
    // duplicate. The insert is what makes the row safe; it is not what makes the process safe.
    await this.assertCreateStillPossible(input);
    // The workflow it names, and what it brings to every other entity, judged as a start judges
    // them (`judgeBuilderSave`), under this lock and before anything is planned or written.
    await (
      await import(
        "../../dynamic-collections/services/builder-workflow-refresh"
      )
    ).judgeBuilderSave("single", input.slug, null, {
      status: input.status === true,
      versions: input.versions ?? null,
      localized: input.localized === true,
      fields: input.fields ?? [],
      workflow: input.workflow,
    });
    // A new Single holds no pair of sibling fields yet, so every pair it is created with is new.
    assertNoNewSiblingClashes(
      { kind: "single", slug: input.slug },
      input.fields ?? [],
      null
    );
    // A field group's fields are changed only in its own editor, for a request's save.
    await judgeFieldGroupCopies(input.fields);

    // 1. PLAN, before anything is persisted or executed. The generator is a validator as well as a
    // renderer, so a request it refuses leaves nothing behind at all — no row, no table — and the
    // corrected retry is a fresh create rather than a collision with its own wreckage.
    const plan = await this.planCreate(input);
    // A translated field marked unique needs an index this server may not be able to key. Refused
    // here, before the main table: the companion is provisioned after it, and a failure there is
    // recorded rather than raised. With no adapter, nothing is applied at all.
    if (this.adapter) {
      refuseUnindexableTranslatedUnique(this.adapter, {
        entity: input.slug,
        builtBy: "collection",
        oldFields: [],
        newFields: plan.fields,
        wasLocalized: false,
        isLocalized: plan.isLocalized,
      });
    }

    // 2. CLEAR THE GROUND. A table already standing where this create is about to build is never
    // adopted: empty, it is dropped so the apply renders every column from THIS request's fields;
    // holding rows, the create is refused — and the refusal is still free, because nothing has
    // been persisted and no statement has run.
    await this.resetOrphanStorage(input);

    // 3. APPLY. Through the Builder save writer where one is set up: it writes the Single's
    // migration and snapshot, as a collection's save does, and in development runs them, so the
    // table is on record for every migration after it. Without one, the DDL runs here as before.
    // The direct apply never throws (a failure is a status the row records); the writer refuses
    // a save it could not write, leaving neither file nor table.
    const deps = this.saveDeps();
    const applied =
      deps === undefined
        ? await this.applyCreateDdl(input, plan)
        : await this.writeCreate(deps, input, plan, journal);
    const migrationStatus = applied.status;

    // 4. RECORD, with the outcome already known.
    //
    // 🔴 Deliberately last, which is where the request handler had it. Writing the intent FIRST
    // would be better — a crash between the two leaves a table nothing has any record of — but only
    // once something exists that can finish an interrupted attempt. Without that, the half-written
    // row owns the slug and refuses every retry, which is a worse state than the orphan it
    // prevents. That recovery half is the migration lock this relocation exists to unblock, and the
    // ordering changes with it rather than before it.
    // The row and the stored schema version in one transaction, so the
    // version's count moves with the save it records (`writeRegistryRows`);
    // the permissions are seeded once it has committed.
    // A migration the writer ran writes the Single's row as `nextly migrate` does, so it stands
    // already and takes the rest of the record.
    const rowWritten =
      deps?.applies === true &&
      (await this.registry.getSingleForWrite(input.slug)) !== null;
    const record = rowWritten
      ? await writeRegistryRowsWith(this.adapter, () =>
          this.registry.updateSingle(input.slug, { ...input, migrationStatus })
        )
      : await this.registry.registerSingle(
          { ...input, migrationStatus },
          { writeRow: write => writeRegistryRowsWith(this.adapter, write) }
        );

    // 5. The journal's row of a create whose file ran here, now that its status is recorded: one
    // row, done or failed with the reason, never "done" for a create the row above records failed.
    await journal.record(migrationStatus, applied.problem);

    return { record, migrationStatus };
  }

  /**
   * Leave the create's table name pointing at nothing, or refuse the create.
   *
   * `CREATE TABLE IF NOT EXISTS` is a no-op against a table that already exists, on every dialect,
   * and the statement runner tolerates already-applied index statements so half-applied schema can
   * be finished. Together those make an apply over a LEFTOVER table silent: a create interrupted
   * between the DDL and the registry write leaves a table no row describes, and a retry with a
   * DIFFERENT field set would adopt that table unchanged — recording `applied` and binding a
   * runtime schema that names columns the table does not have, so every later read and write fails
   * far from the cause. Verifying the adopted table against the requested shape is not an answer
   * either: the DDL generator and the schema descriptor render several field kinds differently
   * (float widths, inline unique constraints, companion-owned columns), so a comparison between
   * them reports working tables as broken.
   *
   * So a standing table is never built over. Which way it goes is decided by the one thing an
   * orphan cannot have:
   *
   * - **Empty**, it is wreckage of an interrupted attempt. The ownership re-assertion above proved
   *   no registered Single claims it as a main table OR as a `_locales` companion, and a table
   *   outside every registered Single's family is one no Nextly path can write rows through — so
   *   nothing can put content into it between the probe and the drop either. It is dropped — with
   *   its own locale companion, its junction tables and its field-group data, each held to the
   *   same emptiness bar first — so
   *   the apply that follows renders every column, index and junction table from this request's
   *   fields, and `applied` describes the table that is actually there.
   * - **Holding rows**, it is somebody's data, and dropping it would destroy exactly what proves
   *   it is not wreckage. The create is refused with the table named and the way forward stated.
   *   Raised rather than recorded: no statement has run and no row is written, so the slug stays
   *   free and the operator can retry after dealing with the table.
   */
  private async resetOrphanStorage(input: CreateSingleInput): Promise<void> {
    const adapter = this.adapter;
    if (!adapter) return;
    // The one rule every kind's create follows (`clearLeftoverStorage`): every table of the family
    // probed first, a family holding rows refused naming each table and its row count, an empty one
    // dropped. A Single's family also holds its field-group data, which `dropSingleStorage` takes
    // with its main and translations tables.
    const { clearLeftoverStorage } = await import(
      "../../schema/services/leftover-storage"
    );
    const { junctionTablesOf } = await import(
      "../../schema/services/field-column-descriptor"
    );
    const { countEntityComponentRows } = await import(
      "../../field-groups/services/teardown-entity-field-group-data"
    );
    await clearLeftoverStorage({
      adapter,
      kind: "single",
      slug: input.slug,
      tableName: input.tableName,
      // A Single's many-to-many fields keep their links in junction tables of its own, by the names
      // this request's fields give them.
      makesJunctionTables: true,
      plannedJunctions: junctionTablesOf(input.tableName, input.fields ?? []),
      // Its field-group rows live in the shared field-group tables, naming its table as their
      // parent, and `dropSingleStorage` deletes them: they count as the leftover's content.
      ownedElsewhere: () =>
        countEntityComponentRows({ adapter, parentTable: input.tableName }),
      logger: this.logger,
      dropFamily: () =>
        this.dropSingleStorage(input.slug, input.tableName, adapter),
    });
  }

  /**
   * Remove a Single: its storage first, then its registry row.
   *
   * The order is the opposite of the create's and for the same reason. A create writes the row last
   * so a failure cannot leave a row describing storage that was never made; a delete drops the
   * storage first so a failure cannot leave storage that no row describes. Both put the registry
   * write on the side where an interruption is visible rather than invisible.
   *
   * Failures propagate here rather than being recorded as a status. A single that cannot be fully
   * removed stays intact and retryable, which is a better state than one whose row is gone while its
   * tables survive: the row is what makes the tables findable.
   */
  async deleteSingle(
    slug: string,
    tableName: string | undefined
  ): Promise<SharedTables> {
    return withSchemaChangeExcluded(
      {
        adapter: this.adapter,
        logger: this.logger,
        label: `delete single "${slug}"`,
        migrationsDir: this.builderSave?.migrationsDir,
        issuesDdl: true,
      },
      () => this.deleteSingleExcluded(slug, tableName)
    );
  }

  private async deleteSingleExcluded(
    slug: string,
    callerTableName: string | undefined
  ): Promise<SharedTables> {
    // 🔴 Re-read before dropping anything. The caller checked `locked` outside this exclusion, and
    // an HMR reload can turn an unlocked UI Single into a locked code-first one in between — after
    // which this would drop the table and call `deleteSingle(..., { force: true })`, walking past
    // the registry's own protection for code-owned records. The table name is taken from the fresh
    // record for the same reason: the caller's copy describes storage as it was.
    //
    // A record that has already gone is NOT an error here. Delete is idempotent by intent, and
    // refusing a second delete would turn a retry into a failure; the teardown below still runs
    // against the caller's table name so a half-finished delete can be completed.
    // As stored, past the registry row cache: a cached row could still say unlocked.
    const current = await this.registry.getSingleForWrite(slug);
    if (current?.locked === true) {
      throw NextlyError.definedInCode({
        thing: "Single",
        change: "delete",
        logContext: {
          reason: "single became locked while awaiting the exclusion",
          slug,
        },
      });
    }
    const tableName = current?.tableName ?? callerTableName;

    // Before anything is dropped, inside the same exclusion as the drops: a
    // declared key into its tables or another owner's element on them refuses
    // the delete by name, and so does either that cannot be read. Asked of a
    // Single whose row is already gone too, since its tables may remain.
    if (tableName) {
      await this.registry.assertNothingDependsOn({
        slug,
        tableName,
        fields: current?.fields ?? [],
      });
    }
    // Those of its tables something else uses stay, whichever step would drop one.
    const shared =
      tableName && this.adapter
        ? await sharedCompanionsOf({
            adapter: this.adapter,
            logger: this.logger,
            going: [
              {
                entityType: "single",
                entitySlug: slug,
                table: tableName,
                fields: current?.fields ?? [],
              },
            ],
          })
        : undefined;
    const keeps = new Set(shared?.stays.keys());

    // `committed` marks the moment the delete is the database's, where it runs in one transaction.
    const remove = (committed: () => void = () => undefined): Promise<void> =>
      this.removeSingle(slug, tableName, current, keeps, committed);

    // Where a Builder save writer is set up, the delete is written as the Single's migration,
    // inside this same exclusion, with its junction tables and relationship keys, so no snapshot
    // after it still records its tables. A Single whose row is already gone has nothing to write
    // from, and finishes its delete alone.
    const deps = current ? this.saveDeps() : undefined;
    if (deps === undefined || !current) {
      await remove();
      return sharedTablesOf(shared);
    }
    const { checkEntitySaveHistory, writeEntityDelete } =
      await loadEntitySave();
    await checkEntitySaveHistory(deps);
    await writeEntityDelete(
      deps,
      {
        kind: "single",
        slug,
        stored: singleEntity(current),
        ...(await entityRelations(
          deps.adapter,
          this.logger,
          current.tableName,
          (current.fields ?? []) as unknown as FieldDefinition[],
          [],
          keeps
        )),
        keepsTables: keeps,
      },
      remove,
      // A failure undone whole changed nothing, so the delete's files are withdrawn with it.
      { rollsBackWhole: this.wholeDeleteAdapter() !== undefined }
    );
    return sharedTablesOf(shared);
  }

  /**
   * The adapter a Single's delete runs in one transaction on, or undefined where it runs in steps.
   *
   * On PostgreSQL and SQLite the storage and the registry row go in one transaction, as a
   * collection's delete does: those databases undo a table drop with the rest, so a failure at
   * any step leaves the whole Single, its translations and its row. MySQL commits each drop as it
   * runs, so there the steps run one by one, ordered so a failure stays retryable.
   */
  private wholeDeleteAdapter(): DrizzleAdapter | undefined {
    const adapter = this.adapter;
    return adapter !== undefined &&
      adapter.getCapabilities().dialect !== "mysql"
      ? adapter
      : undefined;
  }

  /**
   * A Single's junction tables, storage and registry row removed, whole or in steps. `stored` is
   * its record as the delete read it, absent where the row is already gone.
   */
  private removeSingle(
    slug: string,
    tableName: string | undefined,
    stored: { fields?: readonly unknown[] } | null | undefined,
    keeps: ReadonlySet<string>,
    committed: () => void
  ): Promise<void> {
    const fields = stored?.fields ?? [];
    const whole = this.wholeDeleteAdapter();
    return whole !== undefined
      ? this.removeSingleWhole(whole, slug, tableName, fields, committed, {
          rowRead: stored !== undefined && stored !== null,
          keeps,
        })
      : this.removeSingleInSteps(this.adapter, slug, tableName, fields, keeps);
  }

  /**
   * A Single's junction tables, storage and registry row removed one step at a time, each
   * committing as it runs: on MySQL, which commits a table drop and what ran before it, and where
   * no adapter is set up. The order keeps a failure retryable: storage first, the row last.
   */
  private async removeSingleInSteps(
    adapter: DrizzleAdapter | undefined,
    slug: string,
    tableName: string | undefined,
    fields: readonly unknown[],
    keeps: ReadonlySet<string>
  ): Promise<void> {
    if (tableName && adapter) {
      // Its many-to-many junction tables first: each holds a key into the Single's table, and
      // the delete is not done while any stands, so its migration is never recorded applied
      // with them left.
      await this.dropJunctionTables(tableName, fields, adapter, keeps);
      await this.dropSingleStorage(slug, tableName, adapter, keeps);
    }

    // A row a concurrent delete already took is the state this method exists to reach, so it
    // completes rather than failing.
    //
    // The tolerance covers this one call and nothing above it. A teardown or a drop that fails
    // has to surface even when its message mentions something missing, because answering
    // "deleted" to it would leave the registry row present and the storage half removed — the
    // exact state the ordering above is arranged to prevent.
    try {
      await this.registry.deleteSingle(slug, { force: true });
    } catch (error) {
      if (!NextlyError.isNotFound(error)) throw error;
    }
  }

  /**
   * A Single's junction tables, storage and registry row removed in one transaction: the
   * teardowns and drops run through an adapter bound to it (`teardownAdapterIn`), and the row goes
   * on it too (`unregisterSingleIn`). What this process remembers about the Single is forgotten
   * only once the transaction has committed. A row already gone is not an error, as the delete is
   * idempotent; any other failure undoes the whole delete and is thrown.
   */
  private async removeSingleWhole(
    adapter: DrizzleAdapter,
    slug: string,
    tableName: string | undefined,
    fields: readonly unknown[],
    committed: () => void,
    /** Whether the delete read the Single's registry row before it began, and what it leaves. */
    options: { rowRead: boolean; keeps: ReadonlySet<string> }
  ): Promise<void> {
    const [
      { teardownAdapterIn },
      { forgetCompanionReadiness },
      { deleteTransactionInTries },
    ] = await Promise.all([
      import("../../collections/services/teardown-adapter-in-transaction"),
      import("../../i18n/runtime/companion-readiness"),
      import("../../collections/services/delete-transaction-tries"),
    ]);
    let unregistered: UnregisteredSingleRow | undefined;
    try {
      // The row's removal counts the registry write on the same transaction (`unregisterSingleIn`).
      // In tries for a busy table: a try whose wait for a held table ended rolled back whole.
      await deleteTransactionInTries(
        adapter,
        `delete single "${slug}"`,
        line => this.logger.warn(line),
        async tx => {
          const through = teardownAdapterIn(adapter, tx);
          if (tableName) {
            const { keeps } = options;
            await this.dropJunctionTables(tableName, fields, through, keeps);
            await this.dropSingleStorage(slug, tableName, through, keeps);
          }
          unregistered = await this.registry.unregisterSingleIn(tx, slug);
          // A row the delete read, which its removal then did not remove (a row-level rule or a
          // trigger keeping it), would describe storage this transaction dropped: refused here, so
          // the drops roll back with it and the Single stays whole.
          if (options.rowRead && unregistered.removed === 0) {
            throw NextlyError.conflict({
              reason: "state",
              message:
                "The Single's registry entry could not be removed, so nothing was deleted. Check what " +
                "keeps the entry (a row-level rule or a trigger on the registry), then delete again.",
              logContext: { reason: "single-registry-row-not-removed", slug },
            });
          }
        }
      );
    } catch (error) {
      // Mapped as the registry's own delete maps a driver's failure, so every road reports one
      // kind of error.
      if (NextlyError.is(error)) throw error;
      throw NextlyError.fromDatabaseError(
        toDbError(adapter.getCapabilities().dialect, error)
      );
    }
    // The delete is the database's from here: a failure of what follows it no longer undoes it.
    committed();
    // Committed: this process serves the new version at once rather than after its read interval,
    // as a registry write's commit does (`writeRegistryRows`).
    bumpSchemaVersion();
    // What the teardown recorded about the translations table it dropped was recorded against the
    // transaction's adapter, so it is forgotten here against this one, once the drop is durable: a
    // Single made again under the name starts from nothing remembered.
    if (tableName) forgetCompanionReadiness(adapter, `${tableName}_locales`);
    if (unregistered !== undefined) {
      await this.registry.forgetUnregisteredSingle(slug, unregistered);
    }
  }

  /** Drop the junction tables of a Single's many-to-many fields, each where it stands. */
  private async dropJunctionTables(
    tableName: string,
    fields: readonly unknown[],
    adapter: TeardownAdapter,
    keeps: ReadonlySet<string>
  ): Promise<void> {
    // Loaded on demand, as this service loads the column descriptor elsewhere.
    const { junctionTablesOf } = await import(
      "../../schema/services/field-column-descriptor"
    );
    const junctions = junctionTablesOf(
      tableName,
      fields as Parameters<typeof junctionTablesOf>[1]
    );
    for (const junction of junctions.filter(table => !keeps.has(table))) {
      await adapter.dropTable(junction, {
        ifExists: true,
        cascade: adapter.getCapabilities().dialect === "postgresql",
      });
    }
  }

  /**
   * Drop everything a Single stores: its embedded field-group data, its locale companion, and the
   * main table itself, in that order.
   *
   * Shared by the delete path and by the create path's orphan reset, because "remove this Single's
   * storage" is one question and two renderings of the teardown order would drift — the order is
   * load-bearing on two dialects (see the companion comment below).
   */
  private async dropSingleStorage(
    slug: string,
    tableName: string,
    // The adapter itself, or one bound to a delete's transaction.
    adapter: TeardownAdapter,
    keeps: ReadonlySet<string> = new Set()
  ): Promise<void> {
    // Embedded field-group instances point back at this table by a plain string with no foreign
    // key, so the drop below cascades nothing and would strand them. Sweep first.
    const { teardownEntityComponentData } = await import(
      "../../field-groups/services/teardown-entity-field-group-data"
    );
    await teardownEntityComponentData({ adapter, parentTable: tableName });

    // Remove the companion `_locales` table and this single's archive rows before the main table.
    // The companion holds a foreign key to `<main>.id`, so it must go first or the main drop
    // orphans it on PostgreSQL and is rejected by the constraint on MySQL.
    const { teardownEntityI18n } = await import(
      "../../i18n/migration/teardown-entity-i18n"
    );
    await teardownEntityI18n({
      adapter,
      slug,
      tableName,
      kind: "single",
      keepsTable: keeps.has(`${tableName}_locales`),
    });

    // PostgreSQL needs CASCADE to drop dependent objects: the companion's foreign key makes the
    // main table a target, and a non-cascading drop raises rather than proceeding. The other two
    // dialects reject the keyword, so it is asked for only where it means something.
    //
    // The adapter renders this rather than a SQL string built here, because it already owns the
    // two things such a string has to get right on every dialect: quoting the identifier, and
    // turning a driver failure into the normalised database error the callers above expect.
    await adapter.dropTable(tableName, {
      ifExists: true,
      cascade: adapter.getCapabilities().dialect === "postgresql",
    });
  }

  /**
   * Apply a schema change to an existing Single and write the registry row that describes it.
   *
   * The same three phases as `createSingle`, and for the same reason: a lock has to cover the
   * table change and the row write together, and it can only do that where both halves live.
   *
   * 🔴 The phase boundary is what decides whether a failure is raised or recorded, and it replaces
   * a `migrationBegan` flag the request handler carried. Everything that can reject — reading the
   * live table, asking the generator for statements — happens in the PLAN, where the schema is
   * still exactly as it was and the caller's field list has not been saved. Once APPLY starts, a
   * statement may already have run, so a failure is a partly-applied migration that must be
   * recorded rather than a request that never began.
   */
  async updateSingleSchema(
    input: UpdateSingleSchemaInput
  ): Promise<UpdateSingleSchemaResult> {
    // Only named fields at the top level, as a collection's API takes them: a field cannot be
    // created in, or moved into, a group with no name there (`assertTopLevelFieldsNamed`).
    if (input.fields !== undefined) assertTopLevelFieldsNamed(input.fields);
    const saved = await withSchemaChangeExcluded(
      {
        adapter: this.adapter,
        logger: this.logger,
        label: `update single schema "${input.slug}"`,
        migrationsDir: this.builderSave?.migrationsDir,
        // A save that changes only labels, admin options, versioning, revalidation or webhooks
        // writes a registry row and nothing else. Claiming DDL rights for it would make a
        // deployment whose role has DML but not DDL start refusing metadata edits that worked
        // before, because taking the exclusion would try to CREATE the lock table.
        //
        // 🔴 Asked CONSERVATIVELY, and of the request rather than of the transition. This is decided
        // before the lock, so before the record is re-read — and a toggle that looks like a no-op
        // against the caller's stale flags can become a real transition against the refreshed ones,
        // whose DDL would then run with no claim held.
        issuesDdl: mayIssueSchemaDdl(input),
      },
      // A change to its workflow, or to what the workflow needs, takes effect in this process, for
      // every caller of this service, in the same critical section as the write: refreshes
      // serialize with saves, so an older one never publishes over a newer save's.
      async () => {
        const updated = await this.updateSingleSchemaExcluded(input);
        await workflowsFollowSave(
          { workflow: input.updateData.workflow },
          input.slug,
          updated.record
        );
        return updated;
      }
    );
    return saved;
  }

  private async updateSingleSchemaExcluded(
    args: UpdateSingleSchemaInput
  ): Promise<UpdateSingleSchemaResult> {
    // 0. RE-READ the record, now that the exclusion is held.
    //
    // 🔴 The caller read it BEFORE this lock existed, and a storage migration can complete in
    // between. Its `data:registry-definitions` step rewrites `dynamic_singles.fields` into the new
    // field-group vocabulary, so planning from the caller's copy would derive the change from
    // definitions the database no longer holds — and the registry write at the end would put the
    // legacy spelling back, under a marker that now says the migration settled.
    //
    // Holding a lock over the WORK is not enough when the INPUT was sampled outside it. This is the
    // same sampled-versus-held argument the exclusion itself rests on, applied one level up.
    //
    // Only the record is refreshed. The `is*` / `was*` flags describe what the REQUEST asked for and
    // what it is transitioning from, which a migration does not touch — it renames vocabulary, not
    // toggles — so re-deriving them here would substitute this service's reading of the request for
    // the caller's.
    const current = await this.refreshForUpdate(args);

    // 🔴 The plugin judge is re-consulted here for the same reason the create re-consults it: an
    // HMR reload can replace the process-global field-type registry while this request waits, and
    // `planUpdate` below renders DDL against the NEW registration while `updateData.fields` still
    // carries options only the old one accepted.
    const { assertOptionValuesDistinct, assertValidPluginFieldOptions } =
      await import("../../../api/fields-payload");
    assertValidPluginFieldOptions(args.fields ?? []);
    // Nor two options sharing one value, which the stored value could not tell apart.
    assertOptionValuesDistinct(args.fields ?? []);
    // Judged against the fields as stored now, so only a pair of sibling fields this save creates
    // is refused, and one the Single already holds keeps working.
    if (args.fields !== undefined) {
      assertNoNewSiblingClashes(
        { kind: "single", slug: current.slug },
        args.fields,
        current.fields ?? []
      );
      // A field group's fields are changed only in its own editor, for a request's save.
      await judgeFieldGroupCopies(args.fields, () => current.fields);
    }

    // The `was*` flags describe the state being transitioned FROM, so they follow the refreshed
    // record. The `is*`/`has*` flags describe what the request asked for — but only where it
    // actually asked: the caller resolves an absent toggle to the value it read, and that value can
    // be stale. Where the request said nothing, the refreshed record decides.
    //
    // Without this, two overlapping Builder saves plan from mutually inconsistent state: one enables
    // Draft/Published, the next enables localization carrying `hasStatus: false` from before, and
    // the companion is created without `_status` while the row ends up saying it has one.
    const wasLocalized = current.localized === true;
    const wasStatus = current.status === true;
    const hasStatus = args.statusRequested ? args.hasStatus : wasStatus;
    // Where the values live and how each language publishes, before and after: under
    // `experimental.perLanguageStorage` a translation toggle moves no value, and only gives each
    // language a publish state of its own, or takes it away. Every step below reads storage.
    const layout = translationLayoutChange({
      wasLocalized,
      isLocalized: args.localizedRequested ? args.isLocalized : wasLocalized,
      wasStatus,
      hasStatus,
    });
    // The columns settled from the row as this lock holds it (`settle`), before anything changes.
    const settled = args.settle === undefined ? {} : await args.settle(current);
    const input: UpdateSingleSchemaInput = {
      ...args,
      updateData: { ...args.updateData, ...settled },
      existing: current,
      wasLocalized: layout.wasStored,
      wasStatus,
      isLocalized: layout.isStored,
      hasStatus,
      layout,
    };

    // A precondition, so before anything changes: turning translation off drops each language's
    // own publish state, which loses nothing only where it is the entry's.
    if (layout.languagesMustAgreeWithEntry && this.adapter) {
      await assertLanguageStatesAgreeWithEntry(this.adapter, {
        kind: "single",
        slug: args.slug,
        tableName: current.tableName,
      });
    }

    // Asked here, from the flags this exclusion just re-derived, because the caller's reading can
    // be stale: a concurrent save that turned translation on would make this edit a field leaving
    // translation that the caller never saw as one.
    // A field renamed onto a column that is already there is refused here, before anything
    // changes: the archive write of a field leaving translation, just below, is the first write a
    // save makes.
    await this.refuseUnansweredRename(input);
    await this.refuseRenameOntoTakenColumn(input);

    // The history checks a Builder save makes, before that first write, where a writer is set up.
    const deps = this.saveDeps();
    if (deps !== undefined) {
      const { checkEntitySaveHistory } = await loadEntitySave();
      await checkEntitySaveHistory(deps);
    }

    await this.assertFieldsMayLeaveTranslation(input);

    // 1. PLAN. May reject; nothing is persisted and no statement has run.
    const plan = await this.planUpdate(input);
    if (plan) await this.refuseCompanionTakingOthersElements(input, plan);

    // 2. APPLY, then 3. RECORD. The apply returns a status rather than throwing, except for a
    // refusal (see below). Where a writer is set up, the update is written first as the Single's
    // migration, and its row is written inside the step the writer runs (`writeUpdate`).
    if (deps === undefined) {
      return this.recordUpdate(
        input,
        plan ? await this.applyUpdateDdl(input, plan) : undefined
      );
    }
    return this.writeUpdate(deps, input, plan);
  }

  /**
   * Write the registry row an update's outcome describes, and answer it as the response reports
   * it. A save with no schema work at all keeps whatever status the last migration reached.
   *
   * @param notYetApplied Leaving settings applied as a step of their own after this row is written
   *   (`applyLeavingStep`): recorded without them until they have applied, and not reported refused.
   */
  private async recordUpdate(
    input: UpdateSingleSchemaInput,
    outcome:
      | Awaited<ReturnType<SingleMetadataService["applyUpdateDdl"]>>
      | undefined,
    notYetApplied: readonly LeavingSettingStep[] = []
  ): Promise<UpdateSingleSchemaResult> {
    let migrationStatus = input.existing.migrationStatus;
    const updateData = { ...input.updateData };
    let refusedSettings: UpdateSingleSchemaResult["refusedSettings"] = [];
    let failure: UpdateSingleSchemaResult["failure"];
    if (outcome) {
      if (outcome.status === "failed" && outcome.reason !== undefined) {
        failure = {
          reason: outcome.reason,
          keptFiles: [],
          ...(outcome.next === undefined ? {} : { next: outcome.next }),
        };
      }
      const { status: applied, refused } = outcome;
      if (applied !== undefined) {
        updateData.migrationStatus = applied;
        migrationStatus = applied;
      }
      // Leaving settings the database refused: the fields are recorded as the table holds them,
      // without the settings, and hashed as recorded, so the version moves on and the next save
      // sees the settings as a change and applies them.
      const without = [...refused, ...notYetApplied];
      if (without.length > 0 && Array.isArray(updateData.fields)) {
        const recorded = withoutRefusedSettings(
          updateData.fields as FieldDefinition[],
          without
        );
        updateData.fields = recorded;
        updateData.schemaHash = calculateSchemaHash(
          recorded as unknown as FieldConfig[]
        );
      }
      refusedSettings = refused.map(({ field, setting }) => ({
        field,
        setting,
      }));
    }

    // The row and the stored schema version in one transaction
    // (`writeRegistryRows`).
    const record = await writeRegistryRowsWith(this.adapter, () =>
      this.registry.updateSingle(input.slug, updateData, { source: "ui" })
    );

    return {
      record,
      migrationStatus,
      refusedSettings,
      ...(failure === undefined ? {} : { failure }),
    };
  }

  /**
   * Work out what the schema change has to do, reading the live table but changing nothing.
   *
   * Returns null when the save asks nothing of the schema: no field change, no Internationalization
   * transition, and no Draft/Published save on a single that has a companion to keep in step.
   *
   * Allowed to throw, and that is the point. The generator is a validator as well as a renderer —
   * it refuses a required column with no value for the rows already there, or a referenced column
   * SQLite cannot detach — and refusing here, before the apply, is what leaves the table untouched
   * and the caller's field list unsaved.
   */
  /**
   * An update written as the Single's migration through the Builder save writer, then applied
   * (`applyUpdateDdl`): its fields, translation, status and settings as the definition file
   * spells them, with its junction tables, relationship keys and renamed field, so the table any
   * entry point changes stays on record for the migrations after it. A save that asks nothing of
   * the schema writes its settings-only migration, as a collection's does.
   *
   * A failure before the apply, or in its main migration, is thrown as before, with nothing
   * written. Past the main migration the apply reports rather than throws, and so does this. Where
   * the writer then refuses to record the files applied (the database does not stand as their
   * snapshot says), the change has landed and its files are kept: the row is put back as it was
   * recorded and the writer's refusal is thrown, naming the files and the steps that finish the
   * change, the last of them a `nextly migrate` that brings the row in step with the files.
   */
  private async writeUpdate(
    deps: CollectionSaveDeps,
    input: UpdateSingleSchemaInput,
    plan: UpdateDdlPlan | null
  ): Promise<UpdateSingleSchemaResult> {
    const { writeEntitySave } = await loadEntitySave();
    const { before, after, rename, leaving, planned, entityWith, save } =
      await this.updateSaveOf(deps, input, plan);
    // Where the save carries no values across its change, its own migration file applies it in
    // development, as the Builder dialog's save does: run as `nextly migrate` runs one, in tries over
    // a busy table and on SQLite with foreign keys off. A save that carries values keeps the
    // service's own statements, which move them; so does a plan that builds the whole table again
    // (its table missing, say), which a file written as a change to the table cannot do.
    if (
      deps.applies &&
      plan?.describesWholeTable !== true &&
      !(await this.carriesValues(input, before, after, rename))
    ) {
      return this.writeUpdateByFile(deps, input, plan, save);
    }
    // Held in an object, as the step below sets it from inside the writer.
    const ran: {
      outcome?: Awaited<ReturnType<SingleMetadataService["applyUpdateDdl"]>>;
      result?: UpdateSingleSchemaResult;
      rowError?: unknown;
    } = {};
    // The apply and the row it records, as one step: the writer records the files applied only once
    // the row is written. A row that fails once the table has changed keeps the files, recorded
    // applied nowhere, and the failure is thrown.
    const applyAndRecord = async (): Promise<"partly-applied" | undefined> => {
      if (plan) {
        ran.outcome = await this.applyUpdateDdl(
          input,
          plan,
          leaving.length > 0
        );
      }
      try {
        ran.result = await this.recordUpdate(input, ran.outcome, leaving);
      } catch (error) {
        ran.rowError = error;
        return "partly-applied";
      }
      // A companion that failed to follow leaves the main table changed: the files are kept and
      // recorded applied nowhere, never taken as applied.
      return ran.outcome?.status === "failed" ? "partly-applied" : undefined;
    };
    let written: Awaited<ReturnType<typeof writeEntitySave>>;
    try {
      // A plan that builds the whole table again (its table missing) builds what the database
      // lacks, so the check before the push does not take the missing table for drift.
      written = await writeEntitySave(deps, save, applyAndRecord, {
        buildsWholeTable: plan?.describesWholeTable === true,
      });
    } catch (error) {
      if (ran.result === undefined) throw error;
      this.logger.error(
        `[Singles] The update of "${input.slug}" ran, but its migration could not be recorded applied: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      // The row the step wrote describes the requested shape, which no applied file records: it
      // goes back to what was recorded, and the steps the refusal names bring it forward.
      await writeRegistryRowsWith(this.adapter, () =>
        this.registry.updateSingle(input.slug, recordedRowOf(input), {
          source: "ui",
        })
      );
      // The apply registered the requested shape with the running server, which the table does
      // not stand as: forgotten, so the next use rebuilds it from the table as it is.
      if (this.adapter) {
        this.retractRuntimeSchema(this.adapter, input.existing.tableName);
      }
      throw error;
    }
    if ("rowError" in ran) throw ran.rowError;
    noteKeptFiles(ran.result, written);
    if (plan && leaving.length > 0 && ran.outcome?.status !== "failed") {
      const outcome = ran.outcome;
      const refused = await this.applyLeavingStep(
        deps,
        input,
        plan,
        { previous: entityWith(planned), entity: entityWith(after) },
        // Their row, with the settings, inside the step that records their file.
        async () => {
          ran.result = await this.recordUpdate(input, outcome);
        }
      );
      if (refused.length > 0) {
        return this.recordUpdate(input, { status: "failed", refused });
      }
    }
    return ran.result as UpdateSingleSchemaResult;
  }

  /**
   * What an update is written as: the field lists before and after, the rename it makes, the
   * Required and Unique settings of fields leaving translation, which the first file is written
   * without, and the save the writer takes.
   */
  private async updateSaveOf(
    deps: CollectionSaveDeps,
    input: UpdateSingleSchemaInput,
    plan: UpdateDdlPlan | null
  ) {
    const { previousEntity } = await loadEntitySave();
    const existing = input.existing;
    const updateData = input.updateData;
    const before = (existing.fields ?? []) as unknown as FieldDefinition[];
    const after =
      plan?.fields ??
      (updateData.fields as FieldDefinition[] | undefined) ??
      before;
    const rename = await this.detectedFieldRename(before, after);
    // The Required and Unique settings of fields leaving translation are applied after the
    // companion's values are copied, and refused together where those values cannot take them. The
    // first file is written without them, so it matches what the registry records either way; a
    // second records them once they have applied.
    const leaving = plan?.leavingSettings ?? [];
    const planned =
      leaving.length > 0 ? withoutRefusedSettings(after, leaving) : after;
    const entityWith = (fields: FieldDefinition[]) =>
      singleEntity({ ...existing, ...updateData, fields });
    const save: CollectionSave = {
      kind: "single",
      slug: input.slug,
      previous: await previousEntity(
        deps,
        "single",
        input.slug,
        singleEntity(existing)
      ),
      entity: entityWith(planned),
      change: "update",
      ...(rename ? { renamedFields: [rename] } : {}),
      ...(await entityRelations(
        deps.adapter,
        this.logger,
        existing.tableName,
        before,
        after
      )),
    };
    return { before, after, rename, leaving, planned, entityWith, save };
  }

  /**
   * Whether this save carries values across its change, which the service's own statements do and
   * the migration file does not (`pushCarriesValues`): a Required or Unique field leaving
   * translation, a column changing type, a field its row is filled in, or a change reaching a
   * relation's storage. Asked before the save writes anything.
   */
  private async carriesValues(
    input: UpdateSingleSchemaInput,
    before: FieldDefinition[],
    after: FieldDefinition[],
    renamed: { from: string; to: string } | undefined
  ): Promise<boolean> {
    const adapter = this.adapter;
    // Without an adapter there is no table to change, and the service's path reports that.
    if (!adapter) return true;
    const [
      { pushCarriesValues },
      { introspectLiveSnapshot },
      { tableHasRows },
      { DynamicCollectionSchemaService },
      { toSnakeCase },
      { offeredCompanionRename },
      { getSingleRowColumnDescriptor },
    ] = await Promise.all([
      import("../../schema/builder-save/push-carries-values"),
      import("../../schema/pipeline/diff/introspect-live"),
      import("../../schema/pipeline/live-table-facts"),
      import(
        "../../dynamic-collections/services/dynamic-collection-schema-service"
      ),
      import("../../schema/field-rules"),
      import("../../i18n/migration/companion-rename"),
      import("../../schema/services/field-column-descriptor"),
    ]);
    const schemaService = new DynamicCollectionSchemaService(
      undefined,
      this.dialect
    );
    const dialect = adapter.getCapabilities().dialect;
    const tableName = input.existing.tableName;
    // Only a translated field's rename moves a value, on the companion: the rename the Builder
    // dialog offers there (`offeredCompanionRename`). A shared field's rename is the file's.
    const companion = await offeredCompanionRename({
      tableName,
      oldFields: before,
      newFields: after,
      wasLocalized: input.wasLocalized,
      isLocalized: input.isLocalized,
      dialect,
      // A Single's table is built by the collection's generator.
      builtBy: "collection",
    });
    return pushCarriesValues({
      oldFields: before,
      newFields: after,
      wasStored: input.wasLocalized,
      isStored: input.isLocalized,
      statusChanges: input.wasStatus !== input.hasStatus,
      // A companion rename the request declined moves no value: it is dropped and added.
      renamed:
        companion !== undefined &&
        !declinedRename({
          from: { name: companion.rename.from },
          to: { name: companion.rename.to },
        })
          ? companion.rename
          : undefined,
      liveTable: async () =>
        (
          await introspectLiveSnapshot(adapter.getDrizzle(), dialect, [
            tableName,
          ])
        ).tables[0],
      // A kept field whose declared column changes is judged by the push over its stored value,
      // so the rule reads each field's column as the Single's row declares it.
      columnOf: field =>
        getSingleRowColumnDescriptor(field, dialect, "collection"),
      // The rename the service detected, by column: a renamed field is kept, not dropped and added.
      renames: renamed
        ? [{ from: toSnakeCase(renamed.from), to: toSnakeCase(renamed.to) }]
        : [],
      // A Single's one row is filled in, in the service's own statements, for a field new to its
      // table that is required or states a default the row takes: a value the file does not carry.
      singleRow: {
        renamedTo: renamed ? [toSnakeCase(renamed.to)] : [],
        fills: field =>
          field.required === true ||
          schemaService.singleRowFillValue(field) !== undefined,
        // A table that is not there holds no row: a save rebuilding a missing table fills nothing.
        holdsRow: async () =>
          (await adapter.tableExists(tableName)) &&
          tableHasRows(adapter.getDrizzle(), dialect, tableName),
      },
    });
  }

  /**
   * An update whose own migration file the writer runs, in development, and records applied; then
   * the rest of the update follows the table as the file left it (`applyUpdateDdl` past its main
   * migration: the companion, the runtime shape, the status), and the registry row is written.
   *
   * A row that cannot be written after the file has applied is logged and thrown as an internal
   * error, the file left recorded applied: the database stands as the file says, so the same save
   * tried again plans nothing for the table and writes the row.
   */
  private async writeUpdateByFile(
    deps: CollectionSaveDeps,
    input: UpdateSingleSchemaInput,
    plan: UpdateDdlPlan | null,
    save: CollectionSave
  ): Promise<UpdateSingleSchemaResult> {
    const [{ writeEntitySave }, { appliedFieldsOf }] = await Promise.all([
      loadEntitySave(),
      import("../../schema/builder-save/stopped-save"),
    ]);
    // `apply` does not run where the writer runs the file itself.
    await writeEntitySave(deps, save, () => Promise.resolve(undefined), {
      runsFile: true,
      // A file that stops part way is settled to what of it applied: the row then records the
      // fields as far as the database holds them, and the save is thrown as the report of it.
      onSettled: async report => {
        const fields = appliedFieldsOf(
          (input.existing.fields ?? []) as unknown as FieldDefinition[],
          input.fields ?? [],
          report
        );
        await this.recordUpdate(
          {
            ...input,
            fields,
            updateData: {
              ...input.updateData,
              fields,
              schemaHash: calculateSchemaHash(
                fields as unknown as FieldConfig[]
              ),
            },
          },
          { status: "applied", refused: [] }
        );
        // The running server's table follows the fields the row records, as after an apply.
        if (plan) {
          await this.registerUpdatedRuntimeSchema(
            input,
            { ...plan, fields },
            deps.adapter,
            input.isLocalized
          );
        }
      },
    });
    const outcome = plan
      ? await this.applyUpdateDdl(input, plan, false, "file")
      : undefined;
    try {
      return await this.recordUpdate(input, outcome);
    } catch (error) {
      this.logger.error(
        `[Singles] The update of "${input.slug}" ran its migration file, but its registry row could not be written: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      throw NextlyError.internal({
        cause: error instanceof Error ? error : undefined,
        logContext: { slug: input.slug, step: "registry-row-after-file" },
      });
    }
  }

  /**
   * The Required and Unique settings of fields leaving translation, applied once their values are
   * on the shared columns, and written as a migration of their own only once they have applied:
   * refused, they are taken off whole, and no file says the table holds them. Answers the steps
   * refused, or none.
   *
   * In development the writer runs them and records their file; a refusal withdraws it. Elsewhere
   * they run first and their file is written after, for the deploy's `nextly migrate` to find done.
   */
  private async applyLeavingStep(
    deps: CollectionSaveDeps,
    input: UpdateSingleSchemaInput,
    plan: UpdateDdlPlan,
    entities: { previous: UiSchemaEntity; entity: UiSchemaEntity },
    /** Writes the row with the settings, once they have applied. */
    recordApplied: () => Promise<void>
  ): Promise<LeavingSettingStep[]> {
    const { writeEntitySave } = await loadEntitySave();
    const adapter = deps.adapter;
    const tableName = input.existing.tableName;
    const save = {
      kind: "single" as const,
      slug: input.slug,
      previous: entities.previous,
      entity: entities.entity,
      change: "update" as const,
    };
    const applyThem = async (): Promise<LeavingSettingStep[]> => {
      const refused = await this.applyLeavingSettings(adapter, tableName, plan);
      // The fields as the table now holds them, settings and all where they applied.
      await this.registerUpdatedRuntimeSchema(
        input,
        { ...plan, fields: withoutRefusedSettings(plan.fields, refused) },
        adapter,
        input.isLocalized
      );
      if (refused.length === 0) await recordApplied();
      return refused;
    };
    if (!deps.applies) {
      const refused = await applyThem();
      if (refused.length === 0) {
        await writeEntitySave(deps, save, () => Promise.resolve(undefined));
      }
      return refused;
    }
    // Held in an object, as the apply below sets it from inside the writer.
    const ran: { refused: LeavingSettingStep[] } = { refused: [] };
    try {
      await writeEntitySave(deps, save, async () => {
        ran.refused = await applyThem();
        if (ran.refused.length > 0) {
          // Nothing of them applied: their file is withdrawn.
          throw NextlyError.validation({
            errors: [
              {
                path: "fields",
                code: "LEAVING_SETTINGS_REFUSED",
                message:
                  "The settings of fields leaving translation were refused.",
              },
            ],
          });
        }
        return undefined;
      });
    } catch (error) {
      if (ran.refused.length === 0) throw error;
    }
    return ran.refused;
  }

  /**
   * Read the Single again inside the exclusion, and re-check what the caller checked outside it.
   *
   * Both refusals are re-checked rather than trusted: a delete that lands while this request waited
   * leaves nothing to update, and a Single that became `locked` in the same window is code-first
   * now, so applying a UI edit to it would write a row the config is about to contradict.
   */
  /**
   * Refuse the field this save renames when the column it moves to is already there, naming the
   * table and both columns, before anything changes.
   *
   * The renamed field is the one the main table's rule (`detectFieldRename`) finds on the whole
   * field lists, as the plan finds it. Its values move from the table that holds it before the
   * save to the one that holds it after: the companion for a translated field, the main table
   * otherwise (`isFieldLocalized`), so a field leaving or joining translation as it is renamed is
   * judged on both tables. The columns are the ones each spelling names (`renamedColumns`), which
   * a companion column mirrors. A rename an earlier stopped save already made passes.
   */
  private async refuseRenameOntoTakenColumn(
    input: UpdateSingleSchemaInput
  ): Promise<void> {
    const adapter = this.adapter;
    if (!adapter || input.fields === undefined) return;
    await refuseRenamedFieldOntoTakenColumn(
      adapter,
      {
        previousFields: (input.existing.fields ??
          []) as unknown as FieldDefinition[],
        fields: input.fields,
        mainTable: input.existing.tableName,
        wasLocalized: input.wasLocalized,
        isLocalized: input.isLocalized,
        dialect: adapter.getCapabilities().dialect,
        // A Single's table is built by the collection's generator.
        builtBy: "collection",
      },
      { single: input.slug }
    );
  }

  /**
   * Refuse a schema change, on a road that takes the request's answers, that removes a field and
   * adds another of the same type with no answer for the pair (`refuseUnansweredRename`): it is
   * never taken for a rename by guesswork. Asked before anything changes.
   */
  private async refuseUnansweredRename(
    input: UpdateSingleSchemaInput
  ): Promise<void> {
    if (input.fields === undefined) return;
    const { schema, candidates } = await this.renameCandidatesOf(
      input,
      input.fields
    );
    refuseUnansweredRename(
      `The Single "${input.slug}"`,
      candidates,
      field => schema.storageNameOf(input.existing.tableName, field),
      {
        // A stored field without a name names nothing an answer could refer to.
        before: (input.existing.fields ?? []).flatMap(f =>
          typeof f.name === "string" ? [f.name] : []
        ),
        after: input.fields.map(f => f.name),
      }
    );
    schema.refuseRenameJoiningTranslation(
      `The Single "${input.slug}"`,
      candidates,
      { was: input.wasLocalized, is: input.isLocalized }
    );
  }

  /**
   * The translated field the request answered as a drop and an add, from the same candidates the
   * refusal asks about (`translatedFieldDroppedByAnswer`), or none.
   */
  private async translatedFieldDroppedByAnswer(
    input: UpdateSingleSchemaInput
  ): Promise<string | undefined> {
    if (input.fields === undefined) return undefined;
    const { schema, candidates } = await this.renameCandidatesOf(
      input,
      input.fields
    );
    return schema.translatedFieldDroppedByAnswer(
      candidates,
      input.wasLocalized
    );
  }

  /** The pairs this change could be renaming (`renameCandidatesOf`), with the service that read them. */
  private async renameCandidatesOf(
    input: UpdateSingleSchemaInput,
    fields: FieldDefinition[]
  ) {
    const { DynamicCollectionSchemaService } = await import(
      "../../dynamic-collections/services/dynamic-collection-schema-service"
    );
    const schema = new DynamicCollectionSchemaService(undefined, this.dialect);
    return {
      schema,
      candidates: schema.renameCandidatesOf(
        (input.existing.fields ?? []) as unknown as FieldDefinition[],
        fields,
        { was: input.wasLocalized, is: input.isLocalized }
      ),
    };
  }

  /**
   * The first step of a field leaving translation (`archiveFieldsLeavingTranslation`), for a
   * save whose flags were derived inside the exclusion. Nothing is asked when the save sends no
   * fields or the Single is translated neither before nor after it; a save that turns translation
   * off or on is asked too, since a field renamed in it would be left under a name no field has
   * (the preflight decides).
   */
  private async assertFieldsMayLeaveTranslation(
    input: UpdateSingleSchemaInput
  ): Promise<void> {
    if (!input.wasLocalized && !input.isLocalized) return;
    // A save that sends no fields moves nothing unless it turns translation on or off, and with no
    // adapter none of it runs: neither is asked anything.
    if (
      input.fields === undefined &&
      (input.wasLocalized === input.isLocalized || !this.adapter)
    ) {
      return;
    }
    if (!this.adapter) {
      throw NextlyError.internal({
        logContext: {
          reason: "database adapter not initialized",
          slug: input.slug,
        },
      });
    }
    if (input.fields === undefined) {
      // A save that sends no fields still moves every translated field's values as it turns
      // translation on or off, through the companion transition after it, so their columns are
      // asked here what the move would lose.
      const fields = (input.existing.fields ??
        []) as unknown as FieldDefinition[];
      await refuseTranslationMovesLosingDefinition({
        adapter: this.adapter,
        // Singles are built by the collection schema service.
        builtBy: "collection",
        tableName: input.existing.tableName,
        oldFields: fields,
        newFields: fields,
        wasLocalized: input.wasLocalized,
        isLocalized: input.isLocalized,
        surface: "builder",
      });
      return;
    }
    // The site's default language as it is now, the same one the Single's companion reconcile reads.
    const defaultLocale = appLocalization()?.defaultLocale ?? "en";
    await archiveFieldsLeavingTranslation({
      // Singles are built by the collection schema service.
      builtBy: "collection",
      tableName: input.existing.tableName,
      defaultLocale: defaultLocale,
      languageOrder: appLanguageOrder(),
      adapter: this.adapter,
      entity: input.slug,
      kind: "single",
      oldFields: (input.existing.fields ?? []) as unknown as FieldDefinition[],
      newFields: input.fields,
      wasLocalized: input.wasLocalized,
      isLocalized: input.isLocalized,
      // The translated field the request answered as a drop and an add: that removal, and only
      // that one, is the request's.
      ...(await this.droppedByAnswerArgs(input)),
    });
  }

  /** What the translated-field preflight is told of a drop the request answered for, if any. */
  private async droppedByAnswerArgs(
    input: UpdateSingleSchemaInput
  ): Promise<{ renamed?: null; droppedByAnswer?: string }> {
    const droppedByAnswer = await this.translatedFieldDroppedByAnswer(input);
    return droppedByAnswer === undefined
      ? {}
      : { renamed: null, droppedByAnswer };
  }

  private async refreshForUpdate(
    input: UpdateSingleSchemaInput
  ): Promise<DynamicSingleRecord> {
    // As stored, past the registry row cache: the update plans from this row.
    const current = await this.registry.getSingleForWrite(input.slug);

    if (!current) {
      throw NextlyError.notFound({
        logContext: {
          reason: "single disappeared while awaiting the exclusion",
          slug: input.slug,
        },
      });
    }
    if (current.locked) {
      throw NextlyError.definedInCode({
        thing: "Single",
        change: "change",
        logContext: {
          reason: "single became locked while awaiting the exclusion",
          slug: input.slug,
        },
      });
    }

    // 🔴 Refreshing the record fixes what this request PLANS from. It does not fix what it WRITES:
    // the caller composed `updateData.fields` against the definitions it read, and those are written
    // back verbatim at the end. A storage migration that renamed the field-group vocabulary in
    // between would be undone by this save, under a marker that now says it settled.
    //
    // The DEFINITIONS are compared, not a hash of them. `schema_hash` looks like the cheaper
    // question and cannot answer this one: the migration's registry step projects only
    // `["id", fields, config_path]` and rewrites `fields` without recomputing the hash, so the
    // pre- and post-migration hashes are equal precisely when the vocabulary changed. Comparing the
    // thing itself needs nothing to be maintained alongside it.
    //
    // This also catches the case nobody had named: two people editing one Single, where the second
    // save silently discarded the first.
    const seen = stableFieldDefinitions(input.existing.fields);
    const live = stableFieldDefinitions(current.fields);
    if (seen !== live) {
      throw NextlyError.conflict({
        logContext: {
          reason:
            "single's stored field definitions changed while this request awaited the exclusion",
          slug: input.slug,
        },
      });
    }

    return current;
  }

  private async planUpdate(
    input: UpdateSingleSchemaInput
  ): Promise<UpdateDdlPlan | null> {
    const {
      existing,
      fields,
      isLocalized,
      wasLocalized,
      hasStatus,
      wasStatus,
    } = input;
    const previousFields = (existing.fields ??
      []) as unknown as FieldDefinition[];

    // Asked through the shared predicate rather than restated here. `updateSingleSchema` needs the
    // same answer BEFORE it takes the exclusion, and two copies of this condition would agree today
    // and drift silently — with the drift showing up as a schema change running unprotected.
    if (!requestsSchemaWork(input)) return null;

    if (fields === undefined) {
      return {
        leavingSettings: [],
        migrationSQL: "",
        fields: previousFields,
        previousFields,
        describesWholeTable: false,
        ownsMigrationStatus: false,
      };
    }

    const adapter = this.adapter;
    const tableName = existing.tableName;
    const { DynamicCollectionSchemaService } = await import(
      "../../dynamic-collections/services/dynamic-collection-schema-service"
    );
    const schemaService = new DynamicCollectionSchemaService(
      undefined,
      this.dialect
    );

    // With no adapter there is no live table to read and no statement to run. The row still
    // records `pending`, which is what the migration runner looks for.
    if (!adapter) {
      return {
        leavingSettings: [],
        migrationSQL: "",
        fields,
        previousFields,
        describesWholeTable: false,
        ownsMigrationStatus: true,
      };
    }

    // Create or alter is decided HERE, not in the apply, because it is a question about the
    // database's current state and the apply is past the point where questions are safe to ask.
    // A table missing because an earlier create failed is rebuilt rather than altered into
    // nothing.
    if (!(await adapter.tableExists(tableName))) {
      return {
        // i18n: a fresh (re)create omits translatable columns when localized; they belong to the
        // companion.
        leavingSettings: [],
        migrationSQL: schemaService.generateMigrationSQL(tableName, fields, {
          isSingle: true,
          hasStatus,
          localized: isLocalized,
          // A relationship to a renamed collection keys the table it kept.
          targetTables: await saveTables(adapter, {
            tableName,
            entityType: "single",
            before: previousFields,
            after: fields,
          }),
        }),
        fields,
        previousFields,
        // The table is absent, so this renders it in full: every column, index and junction table
        // the desired spec asks for.
        describesWholeTable: true,
        ownsMigrationStatus: true,
      };
    }

    // MySQL commits each schema statement, so a save refused part-way can have renamed a column
    // while the registry still has the old name: the plan starts from the table as it is, or the
    // rename runs again on a column that is gone.
    const startingFields = await this.withRenameAlreadyMade(
      tableName,
      previousFields,
      fields,
      schemaService
    );
    const alterInput = await this.normalizeFieldsForAlter(
      startingFields,
      fields,
      isLocalized || wasLocalized
    );

    // Whether a required column can be added without a value for the rows already there, which
    // columns a foreign key or an index references, and which columns already hold a NULL or are
    // not on the table yet, are facts about the live table. The generator refuses an edit these
    // rule out, which is why they are read before the apply.
    //
    // The null state is read from the SAME reader the collection path uses. Omitting it does not
    // weaken the refusal, it removes it: `refuseTighteningOverNulls` returns at its first guard
    // when neither set is supplied, so a single that tightened a field over rows holding NULL, or
    // over a column an undeployed migration has not added yet, reached the database as
    // nullability SQL that PostgreSQL and MySQL then reject.
    const db = adapter.getDrizzle();
    const liveDialect = adapter.getCapabilities().dialect;
    const liveFacts = await this.readLiveTableFacts(
      db,
      liveDialect,
      tableName,
      // The list this pass will actually diff, as it was before the save: a localized single
      // keeps its translatable columns in a companion table, and they are not this pass's to ask
      // about.
      alterInput.oldFields
    );

    await this.refuseWhatTheValueCannotTake(
      input.slug,
      tableName,
      {
        previousFields: startingFields,
        fields,
        wasLocalized,
        isLocalized,
        migrationStatus: existing.migrationStatus,
      },
      liveFacts.liveColumnTypes,
      schemaService
    );

    // A junction carried to a name the database already holds would meet that table at apply,
    // after earlier statements ran. Asked on the full lists, the ones the junctions are planned on.
    await schemaService.refuseJunctionMovesOntoLiveTables(
      tableName,
      startingFields,
      fields,
      table => adapter.tableExists(table)
    );

    if (liveFacts.tableHasRows !== false) {
      await refuseFillsTheirFieldsRefuse(
        alterInput.oldFields,
        alterInput.newFields,
        this.fieldsLeavingTranslation(input, schemaService),
        schemaService
      );
    }

    // Detected from the FULL field lists: a renamed LOCALIZED field-group
    // field sits in neither side of alterInput (the localized filter removes
    // both spellings), and its association migration must not be excluded
    // along with the column handling.
    const groupMigration = await this.planFieldGroupAssociationMigration(
      adapter,
      previousFields,
      fields
    );

    const deferred = this.withLeavingSettingsDeferred(
      input,
      alterInput.newFields,
      schemaService
    );

    // What SQLite can't alter in place, which the apply rebuilds the table for.
    const sqliteNullability = new Map<string, boolean>();
    const sqliteTypes = new Map<string, SqliteTypeChange>();
    return {
      leavingSettings: deferred.leavingSettings,
      migrationSQL: schemaService.generateAlterTableMigration(
        tableName,
        alterInput.oldFields,
        deferred.newFields,
        {
          // A Single's field defaults are the application's, not its columns'.
          isSingle: true,
          wasStatus,
          hasStatus,
          // The junction tables are decided on the full lists, as a collection's save decides
          // them: a translated many-to-many sits in neither list the main diff sees and still
          // has one.
          junctionFields: { old: startingFields, new: fields },
          tableHasRows: liveFacts.tableHasRows,
          foreignKeysByColumn: liveFacts.foreignKeysByColumn,
          indexNames: liveFacts.indexNames,
          uniqueColumns: liveFacts.uniqueColumns,
          columnsContainingNull: liveFacts.columnsContainingNull,
          columnsAbsentFromTable: liveFacts.columnsAbsentFromTable,
          liveColumnTypes: liveFacts.liveColumnTypes,
          // A key this save adds or changes references the table a renamed target kept.
          targetTables: await saveTables(adapter, {
            tableName,
            entityType: "single",
            before: startingFields,
            after: fields,
          }),
          ...groupMigration,
          onSqliteNullability: (column, required) =>
            sqliteNullability.set(column, required),
          onSqliteTypeChange: (column, change) =>
            sqliteTypes.set(column, change),
        }
      ),
      sqliteNullability,
      sqliteTypes,
      sqliteTypeJudge: this.typeChangeJudgeInRebuild(
        input.slug,
        tableName,
        {
          previousFields: startingFields,
          fields,
          wasLocalized,
          isLocalized,
          migrationStatus: existing.migrationStatus,
        },
        schemaService
      ),
      fields,
      previousFields,
      describesWholeTable: false,
      ownsMigrationStatus: true,
    };
  }

  /**
   * Each field whose type the save changes, judged over the value it holds (in each language, for
   * a translated one), as every road that changes a field's type judges it, read through `db`: the
   * app's database while the save is planned, the rebuild's own transaction where SQLite rebuilds
   * the table (`typeChangeJudgeInRebuild`). Loaded here, as the save preconditions are, so the
   * schema machinery stays out of the service's boot.
   */
  private async typeChangeRefusals(
    db: unknown,
    slug: string,
    tableName: string,
    change: {
      previousFields: FieldDefinition[];
      fields: FieldDefinition[];
      wasLocalized: boolean;
      isLocalized: boolean;
      migrationStatus: string | null | undefined;
    },
    schemaService: Pick<DynamicCollectionSchemaService, "detectFieldRename">
  ) {
    const adapter = this.adapter;
    if (!adapter) return [];
    const [
      {
        entityLabel,
        fieldTypeChangeRefusals,
        perLanguageAfter,
        perLanguageBefore,
      },
      { builtByFor },
    ] = await Promise.all([
      import("../../schema/value-conversion/type-change/field-type-changes"),
      import("../../schema/pipeline/registered-collections"),
    ]);
    const rename = schemaService.detectFieldRename(
      change.previousFields,
      change.fields
    );
    return fieldTypeChangeRefusals(db, adapter.getCapabilities().dialect, {
      label: entityLabel("single", slug),
      table: tableName,
      ...perLanguageBefore(
        { localized: change.wasLocalized },
        tableName,
        change.previousFields
      ),
      ...perLanguageAfter({ localized: change.isLocalized }, change.fields),
      previous: change.previousFields,
      next: change.fields,
      ...(rename !== null
        ? { renamed: new Map([[rename.from.name, rename.to.name]]) }
        : {}),
      migrationStatus: change.migrationStatus ?? null,
      builtBy: builtByFor("single", true),
    });
  }

  /**
   * The same judgement, for the SQLite rebuild that makes a type change: run on the rebuild's own
   * transaction, before its copy, so a value written after the save was planned is judged too, and
   * no write can come between it and the copy (SQLite's one connection runs the transaction alone).
   * The save's statements have run by then, a rename among them, so the fields before are read
   * under the names they now have.
   */
  private typeChangeJudgeInRebuild(
    slug: string,
    tableName: string,
    change: {
      previousFields: FieldDefinition[];
      fields: FieldDefinition[];
      wasLocalized: boolean;
      isLocalized: boolean;
      migrationStatus: string | null | undefined;
    },
    schemaService: Pick<DynamicCollectionSchemaService, "detectFieldRename">
  ): (db: unknown) => Promise<void> {
    const rename = schemaService.detectFieldRename(
      change.previousFields,
      change.fields
    );
    const previousFields =
      rename === null
        ? change.previousFields
        : change.previousFields.map(field =>
            field.name === rename.from.name
              ? { ...field, name: rename.to.name }
              : field
          );
    return async db => {
      const refusals = await this.typeChangeRefusals(
        db,
        slug,
        tableName,
        { ...change, previousFields },
        schemaService
      );
      if (refusals.length === 0) return;
      const { typeChangeError } = await import(
        "../../schema/value-conversion/type-change/field-type-changes"
      );
      const errors = refusals.map(typeChangeError);
      throw NextlyError.validation({
        errors,
        logContext: { single: slug, fields: errors.map(e => e.path) },
      });
    };
  }

  /**
   * Refuses the save, before any statement runs, when the value the Single holds cannot take the
   * change: a field whose type changes to one its value cannot be read as, or would be cut or
   * rounded by (`fieldTypeChangeRefusals`), a field made unique over a repeated value, or a text
   * field narrowed below the value it holds. A Single's table is built by the collection's generator, so the collection save's rule
   * (`refusalsForCollectionSave`) is the one asked. Asked here rather than left to the database,
   * because MySQL would have committed every statement before the refused one, and PostgreSQL's
   * cast would cut a longer value to fit rather than refuse it.
   *
   * @throws NextlyError `VALIDATION_ERROR` naming each field, with the stored value kept out of
   *   the message and the log
   */
  private async refuseWhatTheValueCannotTake(
    slug: string,
    tableName: string,
    change: {
      previousFields: FieldDefinition[];
      fields: FieldDefinition[];
      wasLocalized: boolean;
      isLocalized: boolean;
      /** The registry row's status: a type change while it awaits its migration is refused. */
      migrationStatus: string | null | undefined;
    },
    liveColumnTypes: ReadonlyMap<string, string>,
    schemaService: Pick<
      DynamicCollectionSchemaService,
      "detectFieldRename" | "addedColumnBackfill"
    >
  ): Promise<void> {
    const adapter = this.adapter;
    if (!adapter) return;
    const { refusalsForCollectionSave } = await import(
      "../../dynamic-collections/services/save-preconditions"
    );
    const dialect = adapter.getCapabilities().dialect;
    const { typeChangeError } = await import(
      "../../schema/value-conversion/type-change/field-type-changes"
    );
    const typeChanges = await this.typeChangeRefusals(
      adapter.getDrizzle(),
      slug,
      tableName,
      change,
      schemaService
    );
    const where = await this.whereTheValuesAre(change);
    const onMain = await refusalsForCollectionSave({
      adapter,
      dialect,
      tableName,
      oldFields: where.main.oldFields,
      newFields: where.main.newFields,
      rename: schemaService.detectFieldRename(
        where.main.oldFields,
        where.main.newFields
      ),
      addedColumnBackfill: field => schemaService.addedColumnBackfill(field),
      presentColumns: new Set(liveColumnTypes.keys()),
      // Counts the rows a field made required would break, naming the Single.
      requiredColumns: {
        db: adapter.getDrizzle(),
        entity: { kind: "single", slug },
      },
    });
    const companionTable = `${tableName}_locales`;
    const companionColumns =
      where.companion.oldFields.length > 0
        ? await this.liveColumnsOf(companionTable)
        : undefined;
    const onCompanion = companionColumns
      ? await refusalsForCollectionSave({
          adapter,
          dialect,
          tableName: companionTable,
          oldFields: where.companion.oldFields,
          newFields: where.companion.newFields,
          rename: null,
          // A translated field gains no column here: its language rows are the companion's.
          addedColumnBackfill: () => null,
          presentColumns: companionColumns,
        })
      : [];
    const refusals = [...onMain, ...onCompanion];
    if (refusals.length === 0 && typeChanges.length === 0) return;
    const errors = [
      ...typeChanges.map(typeChangeError),
      ...refusals.map(r => r.error),
    ];
    throw NextlyError.validation({
      errors,
      logContext: {
        single: slug,
        fields: errors.map(e => e.path),
        // What is in the way, for the log only, and never the value itself.
        details: refusals.flatMap(r => (r.logContext ? [r.logContext] : [])),
      },
    });
  }

  /**
   * Where each field's values are before this save, which is where a precondition reads them: on
   * the companion for a field translated before it, on the main table otherwise. A field
   * translated after the save is judged on its length alone, since being unique is a question
   * about the main table's rows.
   */
  private async whereTheValuesAre(change: {
    previousFields: FieldDefinition[];
    fields: FieldDefinition[];
    wasLocalized: boolean;
    isLocalized: boolean;
  }): Promise<{
    main: { oldFields: FieldDefinition[]; newFields: FieldDefinition[] };
    companion: { oldFields: FieldDefinition[]; newFields: FieldDefinition[] };
  }> {
    const { isFieldLocalized } = await import("../../i18n/classify-fields");
    const translatedBefore = new Set(
      change.previousFields
        .filter(f => isFieldLocalized(f, change.wasLocalized))
        .map(f => f.name)
    );
    // Not unique by either rule (`builderColumnIsUnique`): neither its mark nor a one-to-one's
    // cardinality, so a translated relationship made one-to-one is not grouped by its column alone
    // when its index is per language.
    const notUnique = (f: FieldDefinition): FieldDefinition => {
      const options = f.options as { relationType?: unknown } | undefined;
      return f.type === "relationship" && options?.relationType === "oneToOne"
        ? {
            ...f,
            unique: false,
            options: { ...options, relationType: "manyToOne" },
          }
        : { ...f, unique: false };
    };
    const lengthOnly = (f: FieldDefinition): FieldDefinition =>
      isFieldLocalized(f, change.isLocalized) ? notUnique(f) : f;
    return {
      main: {
        oldFields: change.previousFields.filter(
          f => !translatedBefore.has(f.name)
        ),
        newFields: change.fields
          .filter(f => !translatedBefore.has(f.name))
          .map(lengthOnly),
      },
      companion: {
        oldFields: change.previousFields.filter(f =>
          translatedBefore.has(f.name)
        ),
        newFields: change.fields
          .filter(f => translatedBefore.has(f.name))
          .map(notUnique),
      },
    };
  }

  /** The columns `table` has now, or undefined when it does not exist. */
  private async liveColumnsOf(
    table: string
  ): Promise<ReadonlySet<string> | undefined> {
    const adapter = this.adapter;
    if (!adapter) return undefined;
    const { queryLiveColumnTypes } = await import(
      "../../schema/pipeline/live-column-types"
    );
    const live = await queryLiveColumnTypes(
      adapter.getDrizzle(),
      adapter.getCapabilities().dialect,
      [table]
    );
    const columns = live.get(table);
    return columns && columns.size > 0 ? new Set(columns.keys()) : undefined;
  }

  /**
   * The previous fields with a rename this database already made applied to them: the field the
   * main table's rule (`detectFieldRename`) finds renamed, when the live table has its new column
   * and not its old one. Otherwise the previous fields as they are.
   */
  private async withRenameAlreadyMade(
    tableName: string,
    previousFields: FieldDefinition[],
    fields: FieldDefinition[],
    schemaService: Pick<DynamicCollectionSchemaService, "detectFieldRename">
  ): Promise<FieldDefinition[]> {
    const rename = schemaService.detectFieldRename(previousFields, fields);
    const columns = rename ? await this.renamedColumns(rename) : undefined;
    if (!rename || !columns) return previousFields;
    const live = await this.liveColumnsOf(tableName);
    const made = live?.has(columns.to) === true && !live.has(columns.from);
    if (!made) return previousFields;
    return previousFields.map(f =>
      f === rename.from ? { ...rename.from, name: rename.to.name } : f
    );
  }

  /** The columns a rename moves between, or undefined when it renames no column. */
  private async renamedColumns(rename: {
    from: FieldDefinition;
    to: FieldDefinition;
  }): Promise<{ from: string; to: string } | undefined> {
    const adapter = this.adapter;
    if (!adapter) return undefined;
    const { getColumnDescriptor } = await import(
      "../../schema/services/field-column-descriptor"
    );
    const dialect = adapter.getCapabilities().dialect;
    const from = getColumnDescriptor(rename.from, dialect, "collection")?.name;
    const to = getColumnDescriptor(rename.to, dialect, "collection")?.name;
    return from && to && from !== to ? { from, to } : undefined;
  }

  /**
   * `newFields` with the Required and Unique settings of fields leaving translation taken off, and
   * the steps that put them back. Their shared columns are created without the settings, since
   * every entry would otherwise hold NULL or one placeholder until the companion reconcile copies
   * the default language's values in; the settings follow the copy. Each step puts back one
   * setting, from the state the step before it leaves, with the SQL that takes it off again, so a
   * step that committed can be undone on its own. On SQLite, which can't alter a column, a Required
   * setting is carried as the nullability the apply rebuilds the table for; a step with nothing to
   * do is left out. The SQL is planned without the live table's facts, which describe the columns
   * before the migration creates them.
   */
  /**
   * The fields a localized Single that stays localized moves from translated to shared: their
   * column is added open, given each entry's default-language value from the companion, and only
   * then given its settings (`withLeavingSettingsDeferred`). Named after the change, by the main
   * table's rename rule, so a field renamed and made shared leaves under its new name.
   */
  private fieldsLeavingTranslation(
    input: UpdateSingleSchemaInput,
    schemaService: Pick<DynamicCollectionSchemaService, "detectFieldRename">
  ): ReadonlySet<string> {
    const { wasLocalized, isLocalized } = input;
    const previousFields = (input.existing.fields ??
      []) as unknown as FieldDefinition[];
    const rename = schemaService.detectFieldRename(
      previousFields,
      input.fields ?? []
    );
    return new Set(
      wasLocalized && isLocalized
        ? fieldsLeavingTranslationUnder(
            previousFields,
            input.fields ?? [],
            rename ? { from: rename.from.name, to: rename.to.name } : null
          )
        : []
    );
  }

  private withLeavingSettingsDeferred(
    input: UpdateSingleSchemaInput,
    newFields: FieldDefinition[],
    schemaService: Pick<
      DynamicCollectionSchemaService,
      "generateAlterTableMigration" | "plannedColumnTypes" | "detectFieldRename"
    >
  ): { newFields: FieldDefinition[]; leavingSettings: LeavingSettingStep[] } {
    const { hasStatus } = input;
    const leaving = this.fieldsLeavingTranslation(input, schemaService);
    const unconstrained = withoutLeavingConstraints(newFields, leaving);
    const alter = (from: FieldDefinition[], to: FieldDefinition[]) => {
      const sqliteNullability = new Map<string, boolean>();
      const sql = schemaService.generateAlterTableMigration(
        input.existing.tableName,
        from,
        to,
        {
          // A Single's field defaults are the application's, not its columns'.
          isSingle: true,
          wasStatus: hasStatus,
          hasStatus,
          // The type the diff BEFORE this one writes, not the live table's: MySQL restates a
          // whole column definition on every MODIFY, and with none to restate it falls back to
          // the legacy renderer, narrowing a float that diff had just created `double` down to
          // `decimal(10,2)`.
          liveColumnTypes: schemaService.plannedColumnTypes(from),
          onSqliteNullability: (column, required) =>
            sqliteNullability.set(column, required),
        }
      );
      return { sql, sqliteNullability };
    };
    const leavingSettings: LeavingSettingStep[] = [];
    let state = unconstrained;
    newFields.forEach((field, i) => {
      if (unconstrained[i] === field) return;
      for (const setting of leavingFieldConstraints(field, undefined)) {
        const next = state.map((f, j) =>
          j !== i
            ? f
            : setting === "required"
              ? { ...f, required: field.required }
              : { ...f, unique: field.unique }
        );
        const forward = alter(state, next);
        if (forward.sql.trim() !== "" || forward.sqliteNullability.size > 0) {
          leavingSettings.push({
            field: field.name,
            setting,
            forward: forward.sql,
            inverse: alter(next, state).sql,
            sqliteNullability: forward.sqliteNullability,
          });
        }
        state = next;
      }
    });
    return { newFields: unconstrained, leavingSettings };
  }

  /**
   * The options a field-group association rename contributes to the alter
   * generator: the rename pair itself and the registry-resolved physical
   * table per referenced slug.
   *
   * A field-group rename migrates the association key on the group's own
   * table, whose physical name only the registry knows — the storage
   * migration renames comp_ tables to fg_, and a group may carry a historical
   * custom name. Resolved strictly when a rename is detected: a precondition
   * of that migration, since proceeding without it orphans every existing
   * row under the old field name.
   */
  private async planFieldGroupAssociationMigration(
    adapter: DrizzleAdapter,
    oldFields: FieldDefinition[],
    newFields: FieldDefinition[]
  ): Promise<{
    associationRename?: {
      from: FieldDefinition;
      to: FieldDefinition;
    };
    fieldGroupTableNames: ReadonlyMap<string, string>;
  }> {
    const { DynamicCollectionSchemaService } = await import(
      "../../dynamic-collections/services/dynamic-collection-schema-service"
    );
    const rename = new DynamicCollectionSchemaService(
      undefined,
      this.dialect
    ).detectFieldGroupAssociationRename(oldFields, newFields);
    if (!rename) return { fieldGroupTableNames: new Map() };

    const { FieldGroupRegistryService } = await import(
      "../../field-groups/services/field-group-registry-service"
    );
    const registry = new FieldGroupRegistryService(adapter, this.logger);
    const resolved = new Map<string, string>();
    const slugs = new Set<string>();
    // The field groups at this level, those inside a group with no name among them, as the rename
    // above pairs them (`fieldGroupRenamePairs`): a table left unresolved moves no rows.
    for (const f of addressableFields([...oldFields, ...newFields])) {
      for (const slug of fieldGroupSlugList(f)) slugs.add(slug);
    }
    await Promise.all(
      [...slugs].map(async slug => {
        // As stored, past the registry row cache: the DDL is planned against this table.
        const record = await registry.findComponentForWrite(slug);
        if (record) resolved.set(slug, record.tableName);
      })
    );
    const unresolved = [...slugs].filter(slug => !resolved.has(slug));
    if (unresolved.length > 0) {
      throw NextlyError.validation({
        errors: [
          {
            path: `fields.${unresolved.join(", ")}`,
            code: "FIELD_GROUP_TABLE_UNRESOLVED",
            message:
              `Cannot rename this field group: its data lives in tables ` +
              `whose names come from the field-group registry, and no ` +
              `record could be resolved for: ${unresolved.join(", ")}. ` +
              `Restore the missing field group (or remove the field) and ` +
              `save again.`,
          },
        ],
        logContext: { unresolvedFieldGroups: unresolved },
      });
    }
    return {
      associationRename: rename,
      fieldGroupTableNames: resolved,
    };
  }
  /**
   * The two field lists the ALTER diff compares, normalised to describe the same table.
   *
   * Two adjustments, and both exist because the stored field list and the physical table are not
   * the same thing:
   *
   * - The physical table always carries `title`, `slug` and `updated_at`, which the generators add
   *   and the stored definitions may not mention. Without them the diff plans an ADD COLUMN for
   *   columns that already exist. They are matched by the COLUMN a field becomes rather than by
   *   its name: a field named `Title` already owns the `title` column, and prepending the system
   *   one beside it would hand the diff two fields for one column.
   * - i18n: translatable columns live on the companion whenever the single is localized in either
   *   state, so they are dropped from both sides — the main-table diff must never ADD or DROP
   *   them. `reconcileSingleCompanion` owns that side.
   */
  private async normalizeFieldsForAlter(
    previousFields: FieldDefinition[],
    newFields: FieldDefinition[],
    omitLocalizedColumns: boolean
  ): Promise<{ oldFields: FieldDefinition[]; newFields: FieldDefinition[] }> {
    const { resolveLocalizedFieldNames } = await import(
      "../../i18n/classify-fields"
    );
    const { columnsDeclaredBy, fieldsStoredOnRow } = await import(
      "../../schema/services/field-column-descriptor"
    );

    // `localized: false` for the same reason the synthetic declarations carry it: these are
    // main-table system columns, and text-like fields localize by default. Without it the filter
    // below strips them from a localized single's ALTER input, so the diff stops seeing the
    // `title`/`slug` the table already has and plans them as additions.
    const systemFields: FieldDefinition[] = [
      { name: "title", type: "text", required: true, localized: false },
      { name: "slug", type: "text", required: true, localized: false },
    ];
    const updatedAt: FieldDefinition = {
      name: "updatedAt",
      type: "date",
      required: false,
    };

    // The fields whose columns sit on the row (`fieldsStoredOnRow`): those inside a group with no
    // name are columns of this table, and every check and statement planned from these lists
    // reads them, so the group itself, which has no name to give a column, is read through here
    // once. Which are translated is classified from the declared list, as the companion and the
    // entry write classify it, so a field inside such a group stays on the row.
    const omitLocalized = (fields: FieldDefinition[]): FieldDefinition[] => {
      const stored = fieldsStoredOnRow(fields);
      if (!omitLocalizedColumns) return stored;
      const localizedNames = new Set(resolveLocalizedFieldNames(fields, true));
      return stored.filter(f => !localizedNames.has(f.name));
    };

    const normalize = (fields: FieldDefinition[]): FieldDefinition[] => {
      const forAlter = omitLocalized(fields);
      const declared = columnsDeclaredBy(forAlter);
      return [
        ...systemFields.filter(sf => !declared.has(sf.name)),
        ...forAlter,
        updatedAt,
      ];
    };

    return {
      oldFields: normalize(previousFields),
      newFields: normalize(newFields),
    };
  }

  /** The live-table facts the ALTER generator needs, read in one round trip. */
  private async readLiveTableFacts(
    db: unknown,
    dialect: "postgresql" | "mysql" | "sqlite",
    tableName: string,
    previousAlterFields: FieldDefinition[]
  ): Promise<{
    tableHasRows: boolean;
    foreignKeysByColumn: ReadonlyMap<string, readonly string[]>;
    indexNames: ReadonlySet<string>;
    uniqueColumns: ReadonlyMap<string, string | null>;
    columnsContainingNull: ReadonlySet<string>;
    columnsAbsentFromTable: ReadonlySet<string>;
    liveColumnTypes: ReadonlyMap<string, string>;
  }> {
    const {
      readColumnNullState,
      readForeignKeyColumns,
      readIndexNames,
      readUniqueColumns,
      tableHasRows,
    } = await import("../../schema/pipeline/live-table-facts");
    const { queryLiveColumnTypes } = await import(
      "../../schema/pipeline/live-column-types"
    );
    const { columnsThatMayHoldNull } = await import(
      "../../schema/services/field-column-descriptor"
    );

    // Asked of the PREVIOUS definitions, because the refusal is keyed on the
    // column as the live table has it and a rename has not happened yet: the
    // nulls were counted under the old name. A deliberate over-estimate —
    // `readColumnNullState` narrows it to what the catalog reports before it
    // probes anything, so a column this list names and the table lacks comes
    // back as absent rather than as an error.
    const mayHoldNull = columnsThatMayHoldNull(previousAlterFields);
    const [hasRows, foreignKeys, indexes, unique, nullState, liveTypes] =
      await Promise.all([
        tableHasRows(db, dialect, tableName),
        readForeignKeyColumns(db, dialect, tableName),
        readIndexNames(db, dialect, tableName),
        // What each unique index covers, which its name does not say: a column renamed by a save
        // MySQL refused part-way keeps its unique index under the old name, and turning Unique off
        // on the retry has to drop that one.
        readUniqueColumns(db, dialect, tableName),
        readColumnNullState(db, dialect, tableName, mayHoldNull),
        // What each column IS, for MySQL's `MODIFY`, which has to restate a column it is not
        // otherwise changing. Rendering that type asks which renderer built the column, and that
        // has no static answer once the create path reads the canonical descriptor.
        queryLiveColumnTypes(db, dialect, [tableName]),
      ]);
    return {
      tableHasRows: hasRows,
      foreignKeysByColumn: foreignKeys,
      indexNames: indexes,
      uniqueColumns: unique,
      columnsContainingNull: nullState.holdingNull,
      columnsAbsentFromTable: nullState.absent,
      liveColumnTypes: liveTypes.get(tableName) ?? new Map<string, string>(),
    };
  }

  /**
   * Moves the values of fields becoming translated into the default language's companion rows,
   * and returns their names for the companion reconcile to skip.
   */
  private async moveJoiningFieldValues(
    adapter: DrizzleAdapter,
    input: UpdateSingleSchemaInput,
    plan: UpdateDdlPlan
  ): Promise<string[]> {
    const { moveValuesOfFieldsJoiningTranslation } = await import(
      "../../i18n/runtime/move-joining-values"
    );
    return moveValuesOfFieldsJoiningTranslation(adapter, {
      slug: input.slug,
      tableName: input.existing.tableName,
      // A single's table comes from the same builder as a collection's.
      builtBy: "collection",
      defaultLocale: appLocalization()?.defaultLocale ?? "en",
      oldFields: plan.previousFields,
      newFields: plan.fields,
      wasLocalized: input.wasLocalized,
      isLocalized: input.isLocalized,
      // The companion's own `_status`, before and after.
      wasStatus: input.layout?.wasPublishedPerLanguage ?? input.wasStatus,
      status: input.layout?.isPublishedPerLanguage ?? input.hasStatus,
    });
  }

  /**
   * A translated field this save renames has its companion column renamed before the main table
   * changes, outside the step below that records what it catches. A RENAME the database refuses
   * then fails the save with the registry still recording the old field, so saving again retries
   * it. Run with the rest of the companion reconcile instead, a refused RENAME would be recorded
   * as a failed migration under the new field list, leaving nothing for a retry to rename from.
   *
   * Returns the statements that rename it back, for a save the main migration then refuses: the
   * registry still records the old field, and so must the companion. Empty when nothing was
   * renamed.
   *
   * @throws NextlyError `NEXTLY_MIGRATION_APPLY_FAILED` when the database refuses the RENAME
   */
  /**
   * The moves made before the main table changes: a field becoming translated takes its value to
   * the default language's companion row (the main ALTER drops its column), and a translated
   * field's companion column is renamed (`renameTranslatedColumnFirst`). The save's migration file
   * makes both itself, so after it neither is made again, and the companion reconcile plans from
   * the companion as the file left it.
   */
  private async movesBeforeMain(
    adapter: DrizzleAdapter,
    input: UpdateSingleSchemaInput,
    plan: UpdateDdlPlan,
    main: "statements" | "file"
  ): Promise<{ joinedBefore: string[]; undoRename: string[] }> {
    if (main === "file") return { joinedBefore: [], undoRename: [] };
    const joinedBefore = await this.moveJoiningFieldValues(
      adapter,
      input,
      plan
    );
    const undoRename = await this.renameTranslatedColumnFirst(
      adapter,
      input,
      plan
    );
    return { joinedBefore, undoRename };
  }

  private async renameTranslatedColumnFirst(
    adapter: DrizzleAdapter,
    input: UpdateSingleSchemaInput,
    plan: UpdateDdlPlan
  ): Promise<string[]> {
    const rename = await this.companionRenameFirst(adapter, input, plan);
    if (!rename) return [];
    try {
      // Waits for a busy translations table in short tries, as `nextly migrate` waits.
      await applyStatementsInTries(
        this.busyTableWait(adapter),
        rename.forward,
        "the translations table's rename"
      );
    } catch (error) {
      // Tries that ran out say so themselves: the table, what holds it, and that nothing changed.
      if (NextlyError.is(error) && error.code === "NEXTLY_TABLE_BUSY") {
        throw error;
      }
      throw new NextlyError({
        code: "NEXTLY_MIGRATION_APPLY_FAILED",
        publicMessage:
          "The translations of a renamed field could not be moved to its new name, so nothing " +
          "was changed. Saving again tries it again.",
        logMessage: `companion rename refused: ${
          error instanceof Error ? error.message : String(error)
        }`,
        logContext: { slug: input.slug, ...rename.renamed },
        cause: error instanceof Error ? error : undefined,
      });
    }
    return rename.back;
  }

  /**
   * The companion RENAME a save makes before its main migration, and the same rename the other
   * way, decided by the same rule, for a save refused after it. Undefined when the save renames
   * no translated column.
   */
  private async companionRenameFirst(
    adapter: DrizzleAdapter,
    input: UpdateSingleSchemaInput,
    plan: UpdateDdlPlan
  ): Promise<
    | {
        renamed: { from: string; to: string };
        forward: string[];
        back: string[];
      }
    | undefined
  > {
    if (!input.wasLocalized || !input.isLocalized) return undefined;
    const renamed = await this.detectedFieldRename(
      plan.previousFields,
      plan.fields
    );
    const tableName = input.existing.tableName;
    if (!renamed || !(await adapter.tableExists(`${tableName}_locales`))) {
      return undefined;
    }
    const { buildCompanionRenameStatements } = await import(
      "../../i18n/migration/reconcile-companion"
    );
    const { companionColumnNames } = await import(
      "../../i18n/runtime/companion-io"
    );
    const common = {
      tableName,
      dialect: adapter.getCapabilities().dialect,
      // A Single's table is built by the collection's generator.
      builtBy: "collection" as const,
      isLocalized: true,
    };
    const forward = buildCompanionRenameStatements({
      ...common,
      oldFields: plan.previousFields,
      newFields: plan.fields,
      renamed,
      liveCompanionColumns: await companionColumnNames(adapter, tableName),
    });
    if (forward.length === 0) return undefined;
    const back = buildCompanionRenameStatements({
      ...common,
      oldFields: plan.fields,
      newFields: plan.previousFields,
      renamed: { from: renamed.to, to: renamed.from },
    });
    return { renamed, forward, back };
  }

  /**
   * How this save's statements wait for a table another session is using: in short tries, as
   * `nextly migrate` waits, each try after the first noted in the log.
   */
  private busyTableWait(adapter: DrizzleAdapter): BusyTableWait {
    return { adapter, notify: line => this.logger.warn(line) };
  }

  /**
   * Applies the save's main migration. The collection save's runner, so the two apply a migration
   * the same way; MySQL passes over what an earlier refused save already applied, since this plan
   * is drawn from the registry rather than the live table.
   *
   * When the database refuses it, the registry keeps the old field, so a companion column renamed
   * first goes back to the old name with it, and the Single stays readable as it was.
   */
  private async applyMainMigrationOrUndo(
    adapter: DrizzleAdapter,
    slug: string,
    tableName: string,
    plan: UpdateDdlPlan,
    undoRename: readonly string[]
  ): Promise<void> {
    if (
      !plan.migrationSQL &&
      !plan.sqliteNullability?.size &&
      !plan.sqliteTypes?.size
    ) {
      return;
    }
    try {
      await applyMigrationWhole({
        db: adapter.getDrizzle(),
        dialect: adapter.getCapabilities().dialect,
        migrationSQL: plan.migrationSQL,
        entity: "single",
        tolerateApplied: true,
        busyTable: this.busyTableWait(adapter),
        sqliteNullability: {
          adapter,
          tableName,
          required: plan.sqliteNullability ?? new Map(),
          ...(plan.sqliteTypes === undefined
            ? {}
            : { types: plan.sqliteTypes }),
          ...(plan.sqliteTypeJudge === undefined
            ? {}
            : { judge: plan.sqliteTypeJudge }),
        },
      });
    } catch (refusal) {
      await this.undoCompanionRename(adapter, slug, undoRename);
      throw refusal;
    }
  }

  /**
   * Renames a companion column back after the save that renamed it was refused. Logged, not
   * thrown, when the database refuses this too: the save's own refusal is what the caller reports,
   * and the next save finds the column renamed and finishes the change.
   */
  private async undoCompanionRename(
    adapter: DrizzleAdapter,
    slug: string,
    statements: readonly string[]
  ): Promise<void> {
    try {
      for (const statement of statements) {
        await adapter.executeQuery(statement);
      }
    } catch (error) {
      this.logger.error(
        `[Singles] Could not rename the translations column of "${slug}" back after its save ` +
          `was refused; saving again finishes the rename: ${
            error instanceof Error ? error.message : String(error)
          }`
      );
    }
  }

  /** The field this save renames, by field name, decided as the main table's rename is. */
  private async detectedFieldRename(
    previousFields: FieldDefinition[],
    fields: FieldDefinition[]
  ): Promise<{ from: string; to: string } | undefined> {
    const { DynamicCollectionSchemaService } = await import(
      "../../dynamic-collections/services/dynamic-collection-schema-service"
    );
    const rename = new DynamicCollectionSchemaService(
      undefined,
      this.dialect
    ).detectFieldRename(previousFields, fields);
    return rename ? { from: rename.from.name, to: rename.to.name } : undefined;
  }

  /**
   * Refuse, before anything of the save is written or run, what the companion reconcile after the
   * main table's change would drop of another owner's (`removed-elements.ts`). Asked once the plan
   * is made rather than in the apply: a save that runs its own migration file runs it first, so a
   * refusal in the apply would come after the file had changed the main table.
   */
  private async refuseCompanionTakingOthersElements(
    input: UpdateSingleSchemaInput,
    plan: UpdateDdlPlan
  ): Promise<void> {
    const adapter = this.adapter;
    if (!adapter) return;
    const { refuseSingleCompanionTakingOthersElements } = await import(
      "./reconcile-single-companion"
    );
    await refuseSingleCompanionTakingOthersElements(
      await this.companionChange(input, plan, adapter)
    );
  }

  /** The companion's change in this save: what the reconcile applies, and what its drops are judged by. */
  private async companionChange(
    input: UpdateSingleSchemaInput,
    plan: UpdateDdlPlan,
    adapter: DrizzleAdapter
  ): Promise<ReconcileSingleCompanionArgs> {
    return {
      slug: input.slug,
      tableName: input.existing.tableName,
      oldFields: plan.previousFields,
      newFields: plan.fields,
      localized: input.isLocalized,
      wasLocalized: input.wasLocalized,
      // The companion's own `_status`, before and after this save.
      status: input.layout?.isPublishedPerLanguage ?? input.hasStatus,
      wasStatus: input.layout?.wasPublishedPerLanguage ?? input.wasStatus,
      statusFromEntryInEveryLanguage:
        input.layout?.statusFromEntryInEveryLanguage,
      adapter,
      // One rename rule for every column: the main table's decides a translated field's too.
      renamed: await this.detectedFieldRename(plan.previousFields, plan.fields),
    };
  }

  /**
   * Run the plan, reporting how far it got.
   *
   * Returns undefined when the plan owns no status — a flag-only save with no adapter registered
   * asked nothing of the main table's schema, so overwriting the previous verdict with one about a
   * migration that was never requested would be a claim this apply cannot make.
   *
   * The main table's migration runs whole or not at all (`applyMigrationWhole`), and a refusal
   * there is thrown, so the save fails with the database's reason and the registry keeps the fields
   * it had: on PostgreSQL and SQLite nothing changed, and on MySQL the refusal says how far it got,
   * the next save passing over what already ran to finish it.
   *
   * 🔴 Past the main migration it never throws. The PHASE decides that, not the error type: the
   * main table is in its new shape by then, and raising would skip the row write and leave the
   * registry describing storage that no longer matches it. A companion that fails to follow is
   * reported as a failed migration instead.
   */
  private async applyUpdateDdl(
    input: UpdateSingleSchemaInput,
    plan: UpdateDdlPlan,
    /**
     * Leave the Required and Unique settings of fields leaving translation to the caller, which
     * applies them as a step of their own (`applyLeavingStep`): the fields are bound without them.
     */
    deferLeaving = false,
    /**
     * Where the main table's change came from: the plan's own statements, or the save's migration
     * file, which the writer has already run, so only what follows it is done here.
     */
    main: "statements" | "file" = "statements"
  ): Promise<{
    status: SingleMigrationStatus | undefined;
    /** The leaving settings refused, so the fields are recorded without them; else empty. */
    refused: LeavingSettingStep[];
    /** Why a "failed" status was reached, as the admin is told it; the database's words go to the log. */
    reason?: string;
    /** What to do, where saving again would not clear the failure. */
    next?: string;
  }> {
    const adapter = this.adapter;
    const tableName = input.existing.tableName;

    if (!adapter) {
      this.logger.warn(
        "[Singles] No adapter registered, migration not executed"
      );
      return {
        status: plan.ownsMigrationStatus ? "pending" : undefined,
        refused: [],
      };
    }

    const companion = await this.companionChange(input, plan, adapter);
    const { reconcileSingleCompanion } = await import(
      "./reconcile-single-companion"
    );

    // Before the try below, as the migration is: a failure here stops the save before the main
    // table changes.
    const { joinedBefore, undoRename } = await this.movesBeforeMain(
      adapter,
      input,
      plan,
      main
    );

    // Before the try below, which records what it catches: a refusal here has changed nothing
    // the registry should describe, so it fails the save.
    if (main === "statements") {
      await this.applyMainMigrationOrUndo(
        adapter,
        input.slug,
        tableName,
        plan,
        undoRename
      );
    }

    try {
      // Observed, not assumed, and it covers the rebuild case as well as the alter: a plan that
      // created the table has to find it afterwards for "applied" to mean anything.
      if (!(await adapter.tableExists(tableName))) {
        this.logger.error(
          `[Singles] Table "${tableName}" not found after migration update`
        );
        return {
          status: "failed",
          refused: [],
          reason: "its table was not found after the change",
        };
      }

      // 🔴 Past this point the MAIN table holds `plan.fields`. The companion may or may not follow,
      // and the two halves are what the runtime shape is composed from — so from here the position
      // in this method is the evidence for which state is true, and no flag is needed to track it.
      //
      // i18n: provision or alter the companion for the field set being saved — CREATE and seed the
      // default locale from main on enable, restore and archive on disable, ADD/DROP columns as
      // translatable fields change. Reported as a failed migration rather than thrown: the main
      // table is already in its new shape, and the row describing it is what makes a retry possible.
      try {
        await reconcileSingleCompanion({
          ...companion,
          busyTable: this.busyTableWait(adapter),
          joinedBefore,
        });
      } catch (companionError) {
        // 🔴 The shape is RETRACTED here, never rebound, because nothing at this level knows what
        // the table now looks like.
        //
        // A reconcile that fails has stopped somewhere inside a sequence that moves columns between
        // the main table and its companion, and where it stopped decides the answer. Binding the
        // DESIRED shape is wrong when an enable never moved the columns; binding the PREVIOUS one
        // is wrong when a disable had already restored them and failed afterwards, clearing its
        // transition marker; binding nothing is wrong when the main ALTER added a column. Each of
        // those is correct for one stopping point and wrong for another, and the stopping point is
        // not observable from out here.
        //
        // Retracting is the one claim that is always correct: this is no longer describable from
        // here. `ensureSingleRuntimeTable` then rebuilds on the next touch, and its rebuild branch
        // PROBES the database for where the translatable columns physically live — which is the
        // fact every one of those guesses was standing in for.
        this.retractRuntimeSchema(adapter, tableName);
        this.logger.error(
          `[Singles] Companion reconcile failed for "${tableName}": ${
            companionError instanceof Error
              ? companionError.message
              : String(companionError)
          }`
        );
        return {
          status: "failed",
          refused: [],
          reason: "its translations table did not follow the change",
        };
      }

      // The Required and Unique settings of fields leaving translation, now that their shared
      // columns hold the default language's values: all of them or none. Refused, the fields are
      // recorded as the table then holds them, without the settings, and the runtime shape is
      // bound from the same list, so the next save sees the settings as a change and applies them.
      const refused = deferLeaving
        ? []
        : await this.applyLeavingSettings(adapter, tableName, plan);
      const recorded = {
        ...plan,
        fields: withoutRefusedSettings(
          plan.fields,
          deferLeaving ? plan.leavingSettings : refused
        ),
      };

      // 🔴 Registered only once the companion has been reconciled, never before it.
      //
      // The shape this binds is derived from what the single is being saved AS, so on a
      // localization ENABLE it omits the translatable columns — which are still physically on the
      // main table until the companion has taken them. Bind it first and a companion CREATE that
      // then fails leaves the resolver describing a main table that does not exist in that shape,
      // and `ensureSingleRuntimeTable` treats a registration it did not make as owned by whoever
      // made it, so it adopts this one instead of rebuilding. Reads and writes would drop those
      // fields until a restart.
      //
      // Leaving the previous shape in place on failure is the safe direction: it is at worst stale
      // in the same way it was before the save, and the lazy rebuild can still correct it.
      await this.registerUpdatedRuntimeSchema(
        input,
        recorded,
        adapter,
        input.isLocalized
      );

      if (refused.length > 0) return { status: "failed", refused };

      // 🔴 Only a plan that describes the WHOLE table may clear a durable `failed`.
      //
      // A create that got its `CREATE TABLE` through and then failed on an index or a junction
      // table leaves the table PRESENT but incomplete. Every later save takes the alter branch,
      // and an ALTER describes a delta: it re-establishes nothing it does not mention, so an
      // unrelated field edit can run plenty of statements without going anywhere near the missing
      // artifact. Neither "the table exists" nor "something ran" is evidence the schema is whole,
      // and the durable verdict is the only record that it is not.
      //
      // The rebuild branch is the exception because it renders the table from the desired spec in
      // full, so reaching the end of it does mean every artifact was asked for.
      //
      // ⚠️ Known cost, accepted: a create that built the main table and failed only its COMPANION
      // can never clear this, because every retry finds the table present and so takes the alter
      // branch, even when the retry's reconcile succeeds and the schema is now complete. Clearing
      // it correctly needs both halves established, and `migration_status` is one bit — it records
      // that a migration failed, not which half. Verifying the live table against the desired spec
      // is the answer, and until something does, holding a stale `failed` is the safer error: it is
      // visible and blocks nothing, where a wrong `applied` hides an unenforced constraint until a
      // write fails.
      if (
        input.existing.migrationStatus === "failed" &&
        !plan.describesWholeTable
      ) {
        this.logger.warn(
          `[Singles] "${tableName}" is recorded as a failed migration and this save only ` +
            `describes a change to it, so its status is left as failed`
        );
        return {
          status: "failed",
          refused: [],
          reason:
            "an earlier change to it did not finish, and a change to some of its fields does not clear that",
          next: "The server log holds the earlier failure: check the table against the Single's fields.",
        };
      }

      return { status: "applied", refused: [] };
    } catch (error) {
      // 🔴 Everything inside this block is recorded, including a `NextlyError`, and the error TYPE
      // is deliberately not consulted.
      //
      // The tempting rule is "a refusal propagates whatever phase it arrives from", on the grounds
      // that recording one as `failed` would save a field list the table never took. It is the
      // wrong rule here, because by this point the schema may already have changed and raising
      // skips the row write entirely — which leaves the registry describing storage that no longer
      // matches it. Disabling localization is the reachable case: `reconcileSingleCompanion`
      // restores the translations, archives them and DROPS the companion, and only then clears the
      // transition marker, which refuses a slug containing a dot. Raise there and the companion is
      // gone while the row still says the single is localized, so every later read targets a table
      // that no longer exists — silently, and with nothing left to describe the state.
      //
      // Recording is strictly better once a statement has run: `failed` is visible, accurate and
      // retryable, where a raise leaves an inconsistency nothing reports. Refusals belong in the
      // PLAN, which runs before any of this and raises exactly as before; that is what the phase
      // split is for, and it is the only place where raising costs nothing.
      this.logger.error(
        `[Singles] Migration execution failed for "${tableName}": ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      if (plan.migrationSQL) {
        this.logger.error(`[Singles] Migration SQL was: ${plan.migrationSQL}`);
      }
      return {
        status: "failed",
        refused: [],
        reason: "the database refused a step after the change to its table",
      };
    }
  }

  /**
   * Applies the plan's leaving settings, all of them or none, and returns those refused: every one
   * of them, or none.
   * The statements themselves refuse values that cannot take a setting, a value written since the
   * save's first check included. PostgreSQL and SQLite run the steps in one transaction. MySQL
   * commits each schema statement, so a step it refuses has itself and every step before it
   * undone, newest first.
   */
  private async applyLeavingSettings(
    adapter: DrizzleAdapter,
    tableName: string,
    plan: UpdateDdlPlan
  ): Promise<LeavingSettingStep[]> {
    const steps = plan.leavingSettings;
    if (steps.length === 0) return [];
    const dialect = adapter.getCapabilities().dialect;
    const run = (
      migrationSQL: string,
      required: ReadonlyMap<string, boolean> = new Map()
    ) =>
      applyMigrationWhole({
        db: adapter.getDrizzle(),
        dialect,
        migrationSQL,
        entity: "single",
        sqliteNullability: { adapter, tableName, required },
        busyTable: this.busyTableWait(adapter),
      });
    try {
      if (dialect !== "mysql") {
        // On SQLite the Required settings are one rebuild after the steps' statements, all in one
        // transaction.
        await run(
          steps.map(step => step.forward).join("\n--> statement-breakpoint\n"),
          new Map(steps.flatMap(step => [...step.sqliteNullability]))
        );
        return [];
      }
      for (const [i, step] of steps.entries()) {
        try {
          await run(step.forward);
        } catch (error) {
          await this.undoLeavingSettings(adapter, steps.slice(0, i + 1));
          throw error;
        }
      }
      return [];
    } catch (error) {
      this.logger.error(
        `[Singles] The Required and Unique settings of fields leaving translation on ` +
          `"${tableName}" were refused, so the fields are recorded without them: ${
            error instanceof Error ? error.message : String(error)
          }`
      );
      return steps;
    }
  }

  /** Takes off again the leaving settings `steps` applied, newest first. Each is safe to repeat. */
  private async undoLeavingSettings(
    adapter: DrizzleAdapter,
    steps: readonly LeavingSettingStep[]
  ): Promise<void> {
    for (const step of [...steps].reverse()) {
      try {
        await applyMigrationStatements(
          adapter,
          step.inverse,
          this.busyTableWait(adapter)
        );
      } catch (error) {
        this.logger.error(
          `[Singles] Could not take the ${step.setting} setting of "${step.field}" off again ` +
            `after its settings were refused: ${
              error instanceof Error ? error.message : String(error)
            }`
        );
      }
    }
  }
  /**
   * Forget the main table's registered shape, so the next read rebuilds it from the database.
   *
   * Best-effort in the same way the registration is: a resolver that cannot retract leaves the
   * previous entry in place, which is where this path was before the method existed.
   */
  private retractRuntimeSchema(
    adapter: DrizzleAdapter,
    tableName: string
  ): void {
    const resolver = (
      adapter as unknown as { tableResolver?: DynamicSchemaResolver }
    ).tableResolver;
    if (resolver && typeof resolver.retractDynamicSchema === "function") {
      resolver.retractDynamicSchema(tableName);
    }
  }

  /**
   * Rebind the main table to the running server so the next read sees its new column shape.
   *
   * Best-effort, like the create path's: the registry is rebuilt from the database on the next
   * boot, so a failure costs a restart rather than the migration.
   */
  private async registerUpdatedRuntimeSchema(
    input: UpdateSingleSchemaInput,
    plan: UpdateDdlPlan,
    adapter: DrizzleAdapter,
    /**
     * Where the translatable columns physically live RIGHT NOW, which is not always what the save
     * asked for: an enable that failed its companion leaves them on the main table. Passed rather
     * than read from `input.isLocalized` so the caller states what it observed instead of what it
     * intended.
     */
    localized: boolean
  ): Promise<void> {
    try {
      const { generateRuntimeSchema } = await import(
        "../../schema/services/runtime-schema-generator"
      );
      const { table } = generateRuntimeSchema(
        input.existing.tableName,
        plan.fields,
        adapter.getCapabilities().dialect,
        // i18n: the main runtime table omits translatable columns for a localized single, matching
        // where those columns physically are.
        { status: input.hasStatus, localized }
      );
      const resolver = (
        adapter as unknown as { tableResolver?: DynamicSchemaResolver }
      ).tableResolver;
      if (resolver && typeof resolver.registerDynamicSchema === "function") {
        resolver.registerDynamicSchema(input.existing.tableName, table);
      }
    } catch (error) {
      this.logger.warn(
        `[Singles] Runtime schema registration failed for "${input.existing.tableName}": ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }

  /**
   * Render the DDL and work out what the table must look like once it has run.
   *
   * Separated from the apply because the two have opposite contracts: this one is allowed to
   * REJECT the request and must do so before anything is persisted, while the apply must never
   * throw so a failure is still recorded against a row.
   */
  /**
   * Re-run the create's ownership preconditions, inside the exclusion.
   *
   * Asks the same two questions the caller asked and re-uses the same shared guard for the second,
   * rather than restating either: a table another Single already owns, and a slug some other
   * resource kind has taken.
   */
  private async assertCreateStillPossible(
    input: CreateSingleInput
  ): Promise<void> {
    // 🔴 Compared as table FAMILIES, not main names. A Single's storage occupies its main table
    // AND the `_locales` companion beside it, and slug normalisation folds `-` to `_`, so two
    // Singles whose main names differ can still collide on one physical table: `foo-locales`
    // resolves to `single_foo_locales`, which is `single_foo`'s companion. That matters doubly
    // here, because a name this scan clears is one the orphan reset below is licensed to DROP —
    // a main-name comparison would clear another Single's empty companion for destruction.
    const owner = (await this.registry.getAllSingles()).find(
      single =>
        single.slug !== input.slug &&
        singleTableFamiliesCollide(single.tableName, input.tableName)
    );
    if (owner) {
      throw NextlyError.duplicate({
        logContext: {
          reason:
            "another single claimed this table while awaiting the exclusion",
          slug: input.slug,
          tableName: input.tableName,
          ownedBy: owner.slug,
        },
      });
    }

    // The address, judged inside the exclusion every Single create holds, whichever road reached
    // it: by the one rule, then against the collections' and Singles' addresses, which a create
    // that started while this one waited may have added.
    assertAddressAllowed("single", input.slug);
    const adapter = this.adapter;
    if (adapter) {
      await assertGlobalResourceSlugAvailable(adapter, input.slug, {
        addressKind: "single",
      });
    }

    // 🔴 Re-judged here, not only by the caller, because the thing that judges it can CHANGE while
    // this request waits. A plugin field's options are validated by the plugin's own
    // `validateOptions`, read from the process-global field-type registry — and an HMR reload
    // replaces that registry wholesale from inside this same exclusion. A declaration the previous
    // registration accepted would otherwise be planned, built and persisted against the new one,
    // and every later write to the Single would fail on options it rejects.
    //
    // Placed alongside the ownership checks so the whole precondition set is re-established in one
    // place: this method is what a new precondition should be added to.
    const { assertOptionValuesDistinct, assertValidPluginFieldOptions } =
      await import("../../../api/fields-payload");
    assertValidPluginFieldOptions(input.fields);
    // Nor two options sharing one value, which the stored value could not tell apart.
    assertOptionValuesDistinct(input.fields);
  }

  private async planCreate(input: CreateSingleInput): Promise<CreateDdlPlan> {
    // Whether its translatable columns live in its companion (`storesPerLanguage`), for the DDL.
    const isLocalized = storesPerLanguage(input);
    const hasStatus = input.status === true;
    const fields = input.fields as unknown as FieldDefinition[];
    const { DynamicCollectionSchemaService } = await import(
      "../../dynamic-collections/services/dynamic-collection-schema-service"
    );
    const schemaService = new DynamicCollectionSchemaService(
      undefined,
      this.dialect
    );

    const migrationSQL = schemaService.generateMigrationSQL(
      input.tableName,
      fields,
      // i18n: translatable columns are omitted from the main table when localized — they live in
      // the companion `<table>_locales`, provisioned separately. `isSingle` skips the slug column
      // and adds `updated_at`; `hasStatus` adds the column the runtime schema expects when the user
      // opted into Draft/Published.
      {
        isSingle: true,
        hasStatus,
        localized: isLocalized,
        // A relationship to a renamed collection keys the table it kept. With no adapter the
        // statements are never run, and each target's table is spelled from its slug.
        targetTables: this.adapter
          ? await saveTables(this.adapter, {
              tableName: input.tableName,
              entityType: "single",
              before: [],
              after: fields,
            })
          : undefined,
      }
    );

    return { migrationSQL, fields, isLocalized, hasStatus };
  }

  /**
   * Run the create DDL, reporting how far it got.
   *
   * Never throws: a schema change that fails is recorded rather than raised, so the caller still
   * has a row describing what was attempted. That is the same choice the request handler made
   * before this service existed, and it is what makes the state repairable instead of lost.
   */
  /**
   * Write the create's migration and snapshot through the Builder save
   * writer and, in development, run them; then bind the table and provision
   * a translated Single's companion as the direct apply does. Outside
   * development nothing runs, and the row records the Single as pending.
   */
  private async writeCreate(
    deps: CollectionSaveDeps,
    input: CreateSingleInput,
    plan: CreateDdlPlan,
    journal: PendingCreateJournal
  ): Promise<CreateApplied> {
    const { writeCollectionSave } = await loadCollectionSave();
    const save: CollectionSave = {
      kind: "single",
      slug: input.slug,
      previous: null,
      entity: singleEntity({ ...input, fields: plan.fields }),
      change: "create",
      // Its junction tables and relationship keys, which the writer does not
      // derive itself, so the file makes what the Builder made.
      ...(await entityRelations(
        deps.adapter,
        this.logger,
        input.tableName,
        [],
        plan.fields
      )),
    };
    // The create's journal row is this service's to write, once the check below has decided how
    // the create went.
    const written = await writeCollectionSave(deps, save, {
      journal: "caller",
    });
    // Held from here: the file has run and committed, so every way out records the row.
    journal.hold(
      written.journalEvent === undefined
        ? undefined
        : { adapter: deps.adapter, save, event: written.journalEvent }
    );
    if (!deps.applies) return { status: "pending" };
    return this.finishCreate(input, plan, deps.adapter);
  }

  private async applyCreateDdl(
    input: CreateSingleInput,
    plan: CreateDdlPlan
  ): Promise<CreateApplied> {
    const { migrationSQL } = plan;
    const adapter = this.adapter;
    if (!adapter) {
      this.logger.warn(
        "[Singles] No adapter registered, migration not executed"
      );
      return { status: "pending" };
    }

    try {
      // The shared runner, not a private copy: it owns both the splitting rule and the tolerance
      // that makes re-running over half-applied schema the repair case rather than a dead end.
      await applyMigrationStatements(
        adapter,
        migrationSQL,
        this.busyTableWait(adapter)
      );
    } catch (error) {
      const problem = `Migration execution failed for "${input.tableName}": ${
        error instanceof Error ? error.message : String(error)
      }`;
      this.logger.error(`[Singles] ${problem}`);
      return { status: "failed", problem };
    }

    return this.finishCreate(input, plan, adapter);
  }

  /**
   * What follows a create's statements, whoever ran them: the table
   * observed, bound to the running server, and a translated Single's
   * companion provisioned.
   */
  private async finishCreate(
    input: CreateSingleInput,
    plan: CreateDdlPlan,
    adapter: DrizzleAdapter
  ): Promise<CreateApplied> {
    const { fields, isLocalized, hasStatus } = plan;
    // Observed, not assumed. "Applied" has to mean the table is there, holding every requested
    // column as the type asked for: the desired table a push compares the live one with, built as
    // the creating SQL renders a Single's columns (`columnsTheCreateLeftOut`).
    const { buildDesiredTableFromFields } = await import(
      "../../schema/pipeline/diff/build-from-fields"
    );
    const { columnsTheCreateLeftOut, describeColumnsLeftOut } = await import(
      "../../schema/services/created-table-shape"
    );
    const dialect = adapter.getCapabilities().dialect;
    // A failing read is recorded rather than raised, as a failing statement is: the row still
    // describes what was attempted, which is what makes the state repairable.
    let leftOut: Awaited<ReturnType<typeof columnsTheCreateLeftOut>>;
    try {
      leftOut = await columnsTheCreateLeftOut(
        adapter.getDrizzle(),
        dialect,
        buildDesiredTableFromFields(input.tableName, fields, dialect, {
          builtBy: "collection",
          hasStatus,
          localized: isLocalized,
        })
      );
    } catch (error) {
      const problem = `Could not read the columns of "${input.tableName}" after migration: ${
        error instanceof Error ? error.message : String(error)
      }`;
      this.logger.error(`[Singles] ${problem}`);
      return { status: "failed", problem };
    }
    if (leftOut.length > 0) {
      const problem = `Table "${input.tableName}" was not created as requested: ${describeColumnsLeftOut(leftOut)}`;
      this.logger.error(`[Singles] ${problem}`);
      return { status: "failed", problem };
    }

    await this.registerRuntimeSchema(
      input,
      fields,
      adapter,
      hasStatus,
      isLocalized
    );

    // The companion is the other half of a localized single's storage, so failing to provision it
    // leaves translatable values with nowhere to live. Reported as a failed migration rather than
    // thrown: the main table exists and the row describes it, which is what makes a retry possible.
    try {
      const { reconcileSingleCompanion } = await import(
        "./reconcile-single-companion"
      );
      await reconcileSingleCompanion({
        busyTable: this.busyTableWait(adapter),
        slug: input.slug,
        tableName: input.tableName,
        oldFields: [],
        newFields: fields,
        localized: isLocalized,
        // A brand-new single was never localized before, so a localized create is a create-only
        // companion (no seed/drop) rather than an enable transition.
        wasLocalized: false,
        // A single being created has no prior state at all.
        wasStatus: false,
        // A `_status` of each language only where each language publishes on its own: an
        // untranslated Single kept per language under the setting publishes as a document.
        status: publishesPerLanguage(input),
        adapter,
      });
    } catch (error) {
      const problem = `Companion provisioning failed for "${input.tableName}": ${
        error instanceof Error ? error.message : String(error)
      }`;
      this.logger.error(`[Singles] ${problem}`);
      return { status: "failed", problem };
    }

    return { status: "applied" };
  }

  /**
   * Bind the new table to the running server so the next read resolves it.
   *
   * Best-effort by design: the registry is rebuilt from the database on the next boot, so a
   * failure here costs a restart rather than the table. Taken from the adapter that ran the DDL
   * rather than from the container, because that adapter is the one whose reads have to resolve
   * the name and a caller may hold one the container has never seen.
   */
  private async registerRuntimeSchema(
    input: CreateSingleInput,
    fields: FieldDefinition[],
    adapter: DrizzleAdapter,
    hasStatus: boolean,
    isLocalized: boolean
  ): Promise<void> {
    try {
      const { generateRuntimeSchema } = await import(
        "../../schema/services/runtime-schema-generator"
      );
      const { table } = generateRuntimeSchema(
        input.tableName,
        fields,
        adapter.getCapabilities().dialect,
        // i18n: the main runtime table omits translatable columns for a localized single, matching
        // the DDL above.
        { status: hasStatus, localized: isLocalized }
      );
      const resolver = (
        adapter as unknown as { tableResolver?: DynamicSchemaResolver }
      ).tableResolver;
      if (resolver && typeof resolver.registerDynamicSchema === "function") {
        resolver.registerDynamicSchema(input.tableName, table);
      }
    } catch (error) {
      this.logger.warn(
        `[Singles] Runtime schema registration failed for "${input.tableName}": ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }
}

/**
 * Refuses the save, before any statement runs, when a field added to a Single that holds its row
 * states a default its own rules refuse: a `defaultValue` of 0 under `min: 1`, a text longer than
 * its `maxLength`. The row would be filled with that value (`singleRowFillValue`, the value the ADD
 * writes), and every later write of the Single would then refuse what it holds. The value is
 * judged by the entry validator every write answers to, so the two cannot disagree. A field
 * leaving translation is not filled with its default but with each entry's default-language
 * value from the companion (`fieldsLeavingTranslation`), so its default is not judged here.
 *
 * @throws NextlyError `VALIDATION_ERROR` naming each field and the rule its default breaks
 */
async function refuseFillsTheirFieldsRefuse(
  oldFields: FieldDefinition[],
  newFields: FieldDefinition[],
  leavingTranslation: ReadonlySet<string>,
  schemaService: Pick<
    DynamicCollectionSchemaService,
    "detectFieldRename" | "singleRowFillValue"
  >
): Promise<void> {
  const before = new Set(oldFields.map(field => field.name));
  // A renamed field keeps its column and its value; only a field new to the table is filled.
  const renamedTo = schemaService.detectFieldRename(oldFields, newFields)?.to
    .name;
  const { validateEntryData, NOT_AN_ENTRY_WRITE } = await import(
    "../../../shared/lib/entry-validation"
  );
  const errors: { path: string; code: string; message: string }[] = [];
  for (const field of newFields) {
    if (
      before.has(field.name) ||
      field.name === renamedTo ||
      leavingTranslation.has(field.name)
    ) {
      continue;
    }
    const fill = schemaService.singleRowFillValue(field);
    if (fill === undefined) continue;
    const issues = await validateEntryData({ [field.name]: fill }, [field], {
      mode: "create",
      // The value a new field's column is filled with as the schema changes:
      // the schema's own default, which no one writes.
      write: NOT_AN_ENTRY_WRITE,
    });
    for (const issue of issues) {
      errors.push({
        path: `fields.${field.name}`,
        code: "DEFAULT_FAILS_FIELD_RULES",
        message:
          `The default "${field.name}" states would fill the entry this Single already holds, ` +
          `but the field's own rules refuse it. ${issue.message} Change the default or the rule, ` +
          `then save again.`,
      });
    }
  }
  if (errors.length > 0) throw NextlyError.validation({ errors });
}

/**
 * After a Single save this service made, its workflow takes effect in this process
 * (`refreshAfterBuilderSave`): the one place every Single create and schema update reaches, the
 * Builder's and the exported services' alike, so none has to ask for it and none asks twice.
 * Called holding the save's schema lock.
 */
async function workflowsFollowSave(
  sent: { workflow?: unknown },
  slug: string,
  record: { workflow?: unknown }
): Promise<void> {
  await (
    await import("../../dynamic-collections/services/builder-workflow-refresh")
  ).refreshAfterBuilderSave(sent, {
    kind: "single",
    slug,
    workflow: record.workflow,
  });
}
