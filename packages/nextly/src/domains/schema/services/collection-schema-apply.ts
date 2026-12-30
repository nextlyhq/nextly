/**
 * A collection's schema change applied to this database: one apply of the schema pipeline over
 * the whole desired schema, then the collection's translations table brought in step.
 *
 * Both ways a collection's schema changes take this one path: the schema dialog's apply, with the
 * admin's answers, and the Schema Builder's save, with the answers the save makes for itself. So
 * "what does this database still need for this change" has one implementation. The pipeline diffs
 * the live database against the change, which is what lets a change the database refused part-way
 * be finished by applying it again: what landed is already there, and only the rest is planned.
 *
 * In the order the change needs: the translated field's rename answered, the settings of a field
 * leaving translation deferred, the preconditions of a field leaving translation asked before
 * anything is altered, the push, then the companion reconcile, which pushes the deferred settings
 * once the shared columns hold the default language's values.
 *
 * @module domains/schema/services/collection-schema-apply
 */
import { isDeepStrictEqual } from "node:util";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { sql } from "drizzle-orm";

import { registryInFileTransaction } from "../../../dispatcher/helpers/applied-fields-row";
import {
  companionReconcileFailure,
  leavingSettingsStep,
} from "../../../dispatcher/helpers/builder-schema-push";
import { buildFullDesiredSchema } from "../../../dispatcher/helpers/desired-schema";
import {
  getAdapterFromDI,
  getCollectionRegistryFromDI,
  getLoggerFromDI,
  getMigrationJournalFromDI,
} from "../../../dispatcher/helpers/di";
import { NextlyError, type ValidationPublicData } from "../../../errors";
import { reservedSystemFieldNames } from "../../../lib/system-columns";
import { getProductionNotifier } from "../../../runtime/notifications/index";
import type { FieldDefinition } from "../../../schemas/dynamic-collections";
import { appDatabaseUrl } from "../../../shared/lib/database-url";
import { consoleLogger } from "../../../shared/types";
import { withSystemTextFields } from "../../collections/system-text-fields";
import { resolveLocalizedFieldNames } from "../../i18n/classify-fields";
import {
  appLanguageOrder,
  appLocalization,
} from "../../i18n/configured-locales";
import {
  archiveFieldsLeavingTranslation,
  fieldsWithLeavingSettingsDeferred,
} from "../../i18n/migration/archive-preflight";
import { resolveCompanionRename } from "../../i18n/migration/companion-rename";
import {
  companionUniqueIndexName,
  uniqueTranslatedColumns,
} from "../../i18n/migration/companion-unique-indexes";
import { withoutLeavingConstraints } from "../../i18n/migration/field-leaves-translation-rules";
import { applyCompanionTransition } from "../../i18n/migration/held-leaving-drops";
import { buildCompanionTransitionStatements } from "../../i18n/migration/reconcile-companion";
import {
  translationLayoutChange,
  type TranslationLayoutChange,
} from "../../i18n/per-language-storage";
import {
  companionHasStatusColumn,
  liveCompanionShape,
} from "../../i18n/runtime/companion-io";
import { assertLanguageStatesAgreeWithEntry } from "../../i18n/runtime/language-states-agree";
import {
  FirstQuestionWatch,
  landingPush,
  type PushWatch,
} from "../builder-save/landing-push";
import {
  type PushAnswers,
  refusePerLanguageDeletes,
  settleKeptPerLanguage,
} from "../builder-save/per-language-answers";
import { pushCarriesValues } from "../builder-save/push-carries-values";
import { renamedFieldsOf } from "../builder-save/schema-change-save";
import {
  withoutMovedFields,
  type FieldMoveRequest,
} from "../field-moves/check-move";
import { refuseTranslatedMovesBeside } from "../field-moves/plan-moves";
import { refuseCompanionPlanTakingOthersElements } from "../ownership/removed-elements";
import { runStatement } from "../pipeline/_internal/run-statement";
import {
  createApplyDesiredSchema,
  movedOnto,
  type ApplyResult,
} from "../pipeline/apply";
import { RealClassifier } from "../pipeline/classifier/classifier";
import { refuseCompanionRenameSwitch } from "../pipeline/companion-shape-switches";
import { extractDatabaseNameFromUrl } from "../pipeline/database-url";
import { desiredCollectionTable } from "../pipeline/desired-collection-table";
import {
  type NameHolder,
  readIndexColumns,
  readIndexUniqueness,
  readNameHoldersElsewhere,
  readUniqueColumns,
} from "../pipeline/live-table-facts";
import { RealPreCleanupExecutor } from "../pipeline/pre-cleanup/executor";
import {
  BrowserPromptDispatcher,
  type BrowserRenameResolution,
  type LegacyResolutionsBundle,
} from "../pipeline/prompt-dispatcher/browser";
import { PushSchemaPipeline } from "../pipeline/pushschema-pipeline";
import type { PromptDispatcher } from "../pipeline/pushschema-pipeline-interfaces";
import {
  noopMigrationJournal,
  noopPreRenameExecutor,
} from "../pipeline/pushschema-pipeline-stubs";
import { builtByFor } from "../pipeline/registered-collections";
import { RegexRenameDetector } from "../pipeline/rename-detector";
import type { Resolution } from "../pipeline/resolution/types";
import { recoverInterruptedSqliteRebuilds } from "../pipeline/sqlite-rebuild-recovery";
import type { DesiredCollection, DesiredSchema } from "../pipeline/types";
import {
  entityLabel,
  perLanguageAfter,
  perLanguageBefore,
  refuseFieldTypeChanges,
} from "../value-conversion/type-change/field-type-changes";

import { DrizzleStatementExecutor } from "./drizzle-statement-executor";
import { withStoredRelationshipOptions } from "./editor-relationship-fields";
import {
  fieldsStoredOnRow,
  getColumnDescriptor,
  toSnakeCase,
} from "./field-column-descriptor";
import { withSchemaChangeExcluded } from "./schema-change-exclusion";
import { unconfirmedTranslatedDrops } from "./translated-drops";

/**
 * The fields the registry records for a collection before a Schema Builder change, as it records
 * them, so a relationship the change adds over a column an earlier apply already added still gets
 * its foreign key, and one that apply renamed does not. The preview and the apply both hand the
 * pipeline this one list, so they plan the same keys.
 */
export function recordedFieldsOf(collection: {
  fields?: unknown;
}): DesiredCollection["fields"] {
  return Array.isArray(collection.fields)
    ? (collection.fields as DesiredCollection["fields"])
    : [];
}

/**
 * The prompt dispatcher, watched for what another table's drift does to the apply.
 *
 * The apply diffs the whole database, so a table the change does not touch can stop it: a column
 * no definition has would be dropped, unconfirmed, and a pair of columns no change renamed is a
 * question nobody answered. The dispatcher refuses to proceed either way. This records which other
 * tables stopped it, so the refusal names them rather than reading as the change's own.
 */
class DriftWatchingDispatcher implements PromptDispatcher {
  drifted: string[] = [];

  constructor(
    private readonly inner: PromptDispatcher,
    private readonly tableName: string,
    private readonly confirmed: ReadonlySet<string>
  ) {}

  async dispatch(
    args: Parameters<PromptDispatcher["dispatch"]>[0]
  ): ReturnType<PromptDispatcher["dispatch"]> {
    const result = await this.inner.dispatch(args);
    if (result.proceed) return result;
    this.drifted = [
      ...args.events.flatMap(event =>
        event.kind === "destructive_drop" &&
        event.tableName !== this.tableName &&
        !this.confirmed.has(event.id)
          ? [
              `${event.tableName} has a column "${event.columnName}" its definition does not`,
            ]
          : []
      ),
      ...args.candidates.flatMap(candidate =>
        candidate.tableName !== this.tableName
          ? [
              `${candidate.tableName} has a column "${candidate.fromColumn}" where its definition has "${candidate.toColumn}"`,
            ]
          : []
      ),
    ];
    return result;
  }
}

/**
 * The answers a change arrives with, and for a caller that decides every pair of columns itself
 * (the Builder save), `drop_and_add` for each pair on the collection's own table it left
 * unanswered. Such a save has never renamed a column it did not detect as a rename, and the
 * pipeline also offers pairs the save never sees, such as a removed column against a lifecycle
 * column the save adds. Another table's pairs stay unanswered, so its drift stops the apply.
 */
class AnsweringDispatcher implements PromptDispatcher {
  constructor(
    private readonly renameResolutions: BrowserRenameResolution[],
    private readonly eventResolutions: Resolution[],
    private readonly legacyResolutions: LegacyResolutionsBundle | undefined,
    private readonly ownTable: string | undefined,
    private readonly slug: string
  ) {}

  async dispatch(
    args: Parameters<PromptDispatcher["dispatch"]>[0]
  ): ReturnType<PromptDispatcher["dispatch"]> {
    const key = (r: {
      tableName: string;
      fromColumn: string;
      toColumn: string;
    }) => `${r.tableName}::${r.fromColumn}::${r.toColumn}`;
    const answered = new Set(this.renameResolutions.map(key));
    const renamedFrom = new Set(
      this.renameResolutions
        .filter(r => r.choice === "rename")
        .map(r => `${r.tableName}::${r.fromColumn}`)
    );
    // The columns this change removes, by the drops it confirms: only those are
    // its to trade for a column it adds. A column it never made (one added
    // outside the Builder) is left unanswered, so the apply refuses rather than
    // dropping its data.
    const removing = new Set(
      Object.entries(this.legacyResolutions?.byFieldName ?? {})
        .filter(([, answer]) => answer.action === "confirm_drop")
        .map(([name]) => toSnakeCase(name))
    );
    const rest: BrowserRenameResolution[] =
      this.ownTable === undefined
        ? []
        : args.candidates
            .filter(
              c =>
                c.tableName === this.ownTable &&
                removing.has(c.fromColumn) &&
                !answered.has(key(c)) &&
                !renamedFrom.has(`${c.tableName}::${c.fromColumn}`)
            )
            .map(c => ({
              tableName: c.tableName,
              fromColumn: c.fromColumn,
              toColumn: c.toColumn,
              choice: "drop_and_add" as const,
            }));
    const resolutions = [...this.renameResolutions, ...rest];
    const result = await new BrowserPromptDispatcher(
      resolutions,
      this.eventResolutions,
      this.legacyResolutions
    ).dispatch(args);
    if (!result.proceed && this.ownTable !== undefined) {
      const leftover = leftoverColumns(
        this.ownTable,
        args,
        result,
        resolutions
      );
      if (leftover.length > 0) {
        throw columnsNotDescribed(this.slug, this.ownTable, leftover);
      }
    }
    return result;
  }
}

/**
 * The columns of the save's own table that a dispatch of its questions left unanswered, once the
 * answers are applied: each offered as a drop not confirmed exactly once, or as the old side of a
 * rename neither answered nor taken. Read where the dispatch did not proceed. Such a column, one
 * the save never removed, such as one an install from before removed fields dropped their columns
 * kept, would otherwise stop the save as cancelled; the push refuses it naming each
 * (`columnsNotDescribed`), and a save running its own file reads the same decision. Another table's
 * drift is left to the push's own refusal.
 */
export function leftoverColumns(
  ownTable: string,
  args: Pick<
    Parameters<PromptDispatcher["dispatch"]>[0],
    "candidates" | "events"
  >,
  result: Awaited<ReturnType<PromptDispatcher["dispatch"]>>,
  resolutions: readonly BrowserRenameResolution[]
): string[] {
  // Acknowledged as the browser dispatcher acknowledges a drop: exactly one confirm_drop.
  const confirmations = new Map<string, number>();
  for (const r of result.resolutions) {
    if (r.kind === "confirm_drop") {
      confirmations.set(r.eventId, (confirmations.get(r.eventId) ?? 0) + 1);
    }
  }
  const answered = new Set(
    resolutions.map(r => `${r.tableName}::${r.fromColumn}::${r.toColumn}`)
  );
  const renamedFrom = new Set(
    result.confirmedRenames.map(c => `${c.tableName}::${c.fromColumn}`)
  );
  const leftover = new Set<string>();
  for (const event of args.events) {
    if (
      event.kind === "destructive_drop" &&
      event.tableName === ownTable &&
      confirmations.get(event.id) !== 1
    ) {
      leftover.add(event.columnName);
    }
  }
  for (const c of args.candidates) {
    if (
      c.tableName === ownTable &&
      !answered.has(`${c.tableName}::${c.fromColumn}::${c.toColumn}`) &&
      !renamedFrom.has(`${c.tableName}::${c.fromColumn}`)
    ) {
      leftover.add(c.fromColumn);
    }
  }
  return [...leftover];
}

/**
 * The refusal of a save over columns of the collection's own table that no field describes:
 * saving would remove each with its data, so the person drops it by hand or describes it with a
 * field first. One wording, given by the push and by a save that runs its own file alike.
 */
export function columnsNotDescribed(
  slug: string,
  tableName: string,
  columns: readonly string[]
): NextlyError {
  return NextlyError.validation({
    errors: columns.map(column => ({
      path: `columns.${column}`,
      code: "COLUMN_NOT_DESCRIBED",
      message:
        `The collection "${slug}" holds a column "${column}" that no field describes, and ` +
        `saving would remove it with its data. Drop the column by hand, or add a field that ` +
        `describes it, then save again.`,
    })),
    logContext: { slug, tableName, columns: [...columns] },
  });
}

/** One collection's schema change, as either of its callers states it. */
export interface CollectionSchemaChange {
  slug: string;
  /** The registry record as it stands before the change. */
  collection: { tableName: string; fields?: unknown };
  /** The fields the change leaves the collection with. */
  fields: FieldDefinition[];
  wasLocalized: boolean;
  isLocalized: boolean;
  /** Draft/Published as the change leaves it. */
  status: boolean;
  /** Draft/Published as it stood, which the companion's disable restore reads. */
  wasStatus: boolean;
  /** The answers to the pipeline's questions: renames, typed events, and per-field ones. */
  renameResolutions: BrowserRenameResolution[];
  eventResolutions: Resolution[];
  legacyResolutions?: LegacyResolutionsBundle;
  /**
   * The answers that confirm, by field name, the values the change drops beside the push (a
   * translated field's column in the translations table, `unconfirmedTranslatedDrops`), where they
   * differ from `legacyResolutions`: the dialog's counted deletions confirm them too, as on its
   * file road. Absent, `legacyResolutions` answers them.
   */
  confirmedBeside?: LegacyResolutionsBundle;
  /**
   * Whether every pair on the collection's own table not answered above, from a column the change
   * confirms dropping, is a drop and an add: the Builder save's rule, which detects its own
   * renames. The dialog asks the admin.
   */
  dropAndAddUnansweredRenames?: boolean;
  /**
   * The fields the change moves into, out of or between groups, by their paths before and after.
   * Its file carries their values, each language's text with its own statements, so the steps
   * around the file that plan the translations table from the definitions judge the change without
   * them (`withoutMovedFields`).
   */
  moves?: readonly FieldMoveRequest[];
  /**
   * The Required fields the change adds over rows, each with the value the rows already there are
   * filled with. Pushed optional, filled, then pushed Required: a fill answered to the push itself
   * would run before the column it fills exists.
   */
  fills?: ReadonlyArray<{ field: string; value: unknown; required: boolean }>;
  /**
   * Called once a push this change runs may have changed the database (`landingPush`): one that
   * succeeded, or outside PostgreSQL one that failed, whose earlier statements may have stayed.
   * A caller writing the change's migration keeps its files when the change fails after this,
   * and withdraws them when it fails before, as a refusal before the push leaves nothing.
   */
  onLanded?: () => void;
}

/**
 * Apply one collection's schema change to this database, or refuse it.
 *
 * Under the schema lock, whoever calls, so no two applies, and no migration, ever run beside each
 * other: the SQLite recovery below finishes or undoes a rebuild it believes interrupted, which is
 * only safe while nothing else can be in the middle of one. The lock is re-entrant, so a caller
 * already holding it (the Builder save, which also holds it across its file and registry writes)
 * runs inside its own claim; the schema dialog takes it here. A change while another holds it is
 * refused at once, with nothing written.
 *
 * @throws {NextlyError} `NEXTLY_MIGRATION_APPLY_FAILED` with the pipeline's own words when the
 *   push is refused, the refusal of a leaving field's settings as it is, `NEXTLY_TABLE_BUSY` as it
 *   is when the companion's change stopped on a busy table, and `INTERNAL_ERROR` when the push
 *   landed and the companion could not be brought in step otherwise
 */
export async function applyCollectionSchemaChange(
  change: CollectionSchemaChange
): Promise<Extract<ApplyResult, { success: true }>> {
  return withSchemaChangeExcluded(
    {
      adapter: getAdapterFromDI(),
      logger: getLoggerFromDI() ?? consoleLogger,
      label: `apply schema changes to collection "${change.slug}"`,
      // This path runs the push pipeline, so it issues DDL and may create the lock table.
      issuesDdl: true,
    },
    () => applyHoldingSchemaLock(change)
  );
}

/**
 * The fields a schema save sends, as it writes them: each relationship the editor read from an
 * earlier-shaped one written back in its stored shape (`withStoredRelationshipOptions`), matched
 * through the renames the save accepted; and, where asked, each stored built-in field the save
 * left out, kept as stored (`storedBuiltInsLeftOut`).
 *
 * @param sent the field list the save sends
 * @param entity the collection's or Single's row the save is checked and written against
 * @param renames the dialog's answers to the renames its preview paired, when it has any
 * @param options.keepBuiltIns keep each stored built-in field the save left out: a collection's,
 *   which can hold one a demote stored. A Single never stores one (a demote moves collections
 *   only, the admin's Singles store none, and a code-first Single is read-only here).
 */
export function fieldsAsStored<F>(
  sent: readonly F[],
  entity: { tableName: string; fields?: readonly unknown[] | null },
  renames: readonly BrowserRenameResolution[] = [],
  options: { keepBuiltIns?: boolean } = {}
): F[] {
  const stored = (entity.fields ?? []) as unknown as FieldDefinition[];
  const kept = options.keepBuiltIns ? storedBuiltInsLeftOut(stored, sent) : [];
  return [
    ...(kept as unknown as F[]),
    ...withStoredRelationshipOptions(
      sent,
      stored,
      acceptedFieldRenames(
        renames,
        entity.tableName,
        stored,
        sent as unknown as FieldDefinition[]
      )
    ),
  ];
}

/**
 * The stored top-level fields named as a built-in (`reservedSystemFieldNames("builder")`: a
 * collection's and a Single's `title`, `slug` and the rest) that `sent` leaves out. The admin
 * shows these as built-in rows and never sends them, so a save leaving one out has not removed
 * it: a `title` a code-first config declared and `nextly db:sync --demote` stored, translated as a
 * text field is on a translated collection, would otherwise read as leaving translation, offered
 * as renamed into a field the save adds or dropped with its translations.
 */
function storedBuiltInsLeftOut(
  stored: readonly FieldDefinition[],
  sent: readonly unknown[]
): FieldDefinition[] {
  const builtIn = new Set(reservedSystemFieldNames("builder"));
  const sentNames = new Set(
    sent.map(field => (field as { name?: unknown } | null)?.name)
  );
  return stored.filter(
    field => builtIn.has(field.name) && !sentNames.has(field.name)
  );
}

/**
 * Each rename the admin accepted on `tableName`, as the fields it pairs: the stored field and the
 * field the save renames it to, matched by their columns. A rename naming a column neither list
 * holds pairs nothing.
 */
function acceptedFieldRenames<F extends { name: string }>(
  renames: readonly {
    tableName: string;
    fromColumn: string;
    toColumn: string;
    choice: string;
  }[],
  tableName: string,
  oldFields: readonly F[],
  newFields: readonly F[]
): { from: F; to: F }[] {
  const byColumn = (fields: readonly F[], column: string) =>
    fields.find(field => toSnakeCase(field.name) === column);
  return renames.flatMap(rename => {
    if (rename.tableName !== tableName || rename.choice !== "rename") {
      return [];
    }
    const from = byColumn(oldFields, rename.fromColumn);
    const to = byColumn(newFields, rename.toColumn);
    return from && to ? [{ from, to }] : [];
  });
}

/**
 * Refuse a change that makes a main-table column unique, by its Unique mark or by a relationship
 * becoming one-to-one, while the column's entries already repeat a value.
 *
 * The database refuses the unique index part-way through the apply, and MySQL keeps every schema
 * statement that ran before it. So the question is asked first, by the precondition the service's
 * save asks (`refusalsForCollectionSave`, uniqueness only), and the two roads refuse alike. The
 * schema dialog asks it before its save writer too, which runs no push. A
 * translated field's column is its companion's, whose per-language uniqueness is judged where the
 * companion's unique indexes are made.
 */
export async function refuseUniqueOverRepeats(args: {
  adapter: DrizzleAdapter;
  tableName: string;
  /** The stored fields; none when the row records none. */
  oldFields: FieldDefinition[] | undefined;
  newFields: FieldDefinition[];
  wasLocalized: boolean;
  isLocalized: boolean;
  /** The renames the admin accepted: a renamed field's values are checked under its old column. */
  renames?: readonly {
    tableName: string;
    fromColumn: string;
    toColumn: string;
    choice: string;
  }[];
  /** The one value an added Required field gives every existing entry; the dialog sends none. */
  fills?: readonly { field: string; value: unknown }[];
}): Promise<void> {
  const { adapter, tableName } = args;
  // A table still to be made holds no entries, so nothing can repeat yet.
  if (!(await adapter.tableExists(tableName))) return;
  const [
    { refusalsForCollectionSave },
    { introspectLiveSnapshot },
    { readUniqueColumns },
  ] = await Promise.all([
    import("../../dynamic-collections/services/save-preconditions"),
    import("../pipeline/diff/introspect-live"),
    import("../pipeline/live-table-facts"),
  ]);
  const onMain = (fields: FieldDefinition[], localized: boolean) => {
    const translated = new Set(resolveLocalizedFieldNames(fields, localized));
    return fields.filter(field => !translated.has(field.name));
  };
  const live = await introspectLiveSnapshot(
    adapter.getDrizzle(),
    adapter.dialect,
    [tableName]
  );
  // The stored fields leave out the `title` and `slug` every table is built with, so they are added
  // back: a title made unique is then a column the table holds, whose repeats are counted, not a
  // field the save adds, which every entry would hold as NULL. One the author declared stays theirs.
  // The two added back say they are not translated, so they stay on the shared row of a translated
  // collection, whose columns these are.
  const oldFields = onMain(
    withSystemTextFields(args.oldFields ?? []),
    args.wasLocalized
  );
  const newFields = onMain(args.newFields, args.isLocalized);
  const refusals = await refusalsForCollectionSave({
    adapter,
    dialect: adapter.dialect,
    tableName,
    oldFields,
    newFields,
    renames: acceptedFieldRenames(
      args.renames ?? [],
      tableName,
      oldFields,
      newFields
    ),
    // A column this apply adds takes NULL in every existing entry, which never repeats, unless
    // the change fills it with one value, which every entry then shares.
    addedColumnBackfill: field => {
      const fill = args.fills?.find(each => each.field === field.name);
      return fill === undefined || fill.value === null
        ? null
        : JSON.stringify(fill.value);
    },
    presentColumns: new Set(
      live.tables[0]?.columns.map(column => column.name) ?? []
    ),
    // Unique as the live table holds it, not as the previous definition says.
    liveUniqueColumns: new Set(
      (
        await readUniqueColumns(
          adapter.getDrizzle(),
          adapter.dialect,
          tableName
        )
      ).keys()
    ),
    only: "uniqueness",
  });
  if (refusals.length > 0) {
    throw NextlyError.validation({
      errors: refusals.map(refusal => refusal.error),
      logContext: {
        tableName,
        fields: refusals.map(refusal => refusal.error.path),
        details: refusals.flatMap(refusal =>
          refusal.logContext ? [refusal.logContext] : []
        ),
      },
    });
  }
}

/** The registry and the adapter, which a schema change cannot run without. */
function requireSchemaChangeDeps(slug: string) {
  const registry = getCollectionRegistryFromDI();
  if (!registry) {
    throw NextlyError.internal({
      logContext: { reason: "collection-registry-not-initialized", slug },
    });
  }
  const adapter = getAdapterFromDI();
  if (!adapter) {
    throw NextlyError.internal({
      logContext: { reason: "adapter-not-initialized", slug },
    });
  }
  return { registry, adapter };
}

type SchemaChangeDeps = ReturnType<typeof requireSchemaChangeDeps>;
type ApplyDesired = ReturnType<typeof createApplyDesiredSchema>;

/**
 * The pipeline's apply for this change, answering from the change itself, and the dispatcher that
 * watched what another table's drift did to it.
 */
function changeApply(change: CollectionSchemaChange, deps: SchemaChangeDeps) {
  const { slug } = change;
  const { tableName } = change.collection;
  const { adapter, registry } = deps;
  // `dialect` is an abstract readonly property on DrizzleAdapter, not a method.
  const dialect = adapter.dialect;
  const db = adapter.getDrizzle();
  const databaseName =
    dialect === "mysql"
      ? extractDatabaseNameFromUrl(appDatabaseUrl(process.env)?.url)
      : undefined;
  const defaultLocale = appLocalization()?.defaultLocale ?? "en";
  // The answers arrive with the change, so nothing is asked mid-apply: the dialog collected them
  // from the admin, and the save makes them itself.
  const promptDispatcher = new DriftWatchingDispatcher(
    new AnsweringDispatcher(
      change.renameResolutions,
      change.eventResolutions,
      change.legacyResolutions,
      change.dropAndAddUnansweredRenames === true ? tableName : undefined,
      change.slug
    ),
    tableName,
    new Set(
      change.eventResolutions
        .filter(resolution => resolution.kind === "confirm_drop")
        .map(resolution => resolution.eventId)
    )
  );
  // Notes a push refused at its first question, which ran no statement, and one whose pipeline
  // completed its apply, which a failure after it (the version read below) does not undo
  // (`landingPush`).
  const firstQuestion = new FirstQuestionWatch();
  let completed = false;
  const watch: PushWatch = {
    starting: () => {
      firstQuestion.starting();
      completed = false;
    },
    stopped: () => firstQuestion.stopped(),
    completed: () => completed,
  };
  const apply = createApplyDesiredSchema({
    applyPipeline: async (desiredArg, sourceArg, channelArg) => {
      const pipeline = new PushSchemaPipeline({
        executor: new DrizzleStatementExecutor(dialect, db),
        renameDetector: new RegexRenameDetector(),
        classifier: new RealClassifier(),
        promptDispatcher: firstQuestion.watching(promptDispatcher),
        preRenameExecutor: noopPreRenameExecutor,
        preCleanupExecutor: new RealPreCleanupExecutor(),
        // The real journal from DI, with a noop fallback for callers that bypass DI.
        migrationJournal: getMigrationJournalFromDI() ?? noopMigrationJournal,
        notifier: getProductionNotifier(),
        // The adapter `db` belongs to: a SQLite push runs in its transaction.
        adapter,
      });
      const result = await pipeline.apply({
        desired: desiredArg,
        db,
        dialect,
        source: sourceArg,
        promptChannel: channelArg,
        databaseName,
        // A translated field's values the companion's step after the push drops, asked of the push
        // by field name, as the save's own file road asks them.
        unconfirmedDropsBeside: async () => {
          const legacy = change.confirmedBeside ?? change.legacyResolutions;
          const unconfirmed = await unconfirmedTranslatedDrops({
            tableName,
            builtBy: "collection",
            dialect,
            oldFields: (change.collection.fields ??
              []) as unknown as FieldDefinition[],
            newFields: change.fields,
            wasLocalized: change.wasLocalized,
            isLocalized: change.isLocalized,
            renameResolutions: change.renameResolutions,
            ...(legacy === undefined ? {} : { legacy }),
          });
          return unconfirmed.map(field => field.name);
        },
        // Tagged with the collection, so the notifications name what changed.
        uiTargetSlug: slug,
        uiTargetKind: "collection" as const,
        // A field becoming translated keeps its value as this language's; the apply moves it
        // after its prompts and refusals, before it drops the main column.
        defaultLocale,
      });
      if (result.success) completed = true;
      return result;
    },
    // Neither caller asks the pipeline for its optimistic check: the dialog checks the version
    // before calling, and the save runs under the schema lock.
    readSchemaVersionForSlug: () => Promise.resolve(null),
    readNewSchemaVersionsForSlugs: async (slugs: string[]) => {
      const out: Record<string, number> = {};
      for (const each of slugs) {
        const version = (await registry.getCollectionBySlug(each))
          ?.schemaVersion;
        if (typeof version === "number") out[each] = version;
      }
      return out;
    },
  });
  return { apply, promptDispatcher, defaultLocale, watch };
}

/**
 * The refusal of an apply the pipeline did not complete: another table's drift named, with the
 * way on, or else the push's own words, under the code its status already was. A precondition the
 * push refused carries each refusal by field and code, which the admin reads to say which field
 * and why; those are passed on.
 */
function refusedApply(
  slug: string,
  drifted: readonly string[],
  error: { code: string; message: string; details?: unknown }
): NextlyError {
  const { message } = error;
  // Another table stopped it: named, with what differs and the way on, so the change is not
  // taken for the one refused.
  if (drifted.length > 0) {
    return new NextlyError({
      code: "NEXTLY_MIGRATION_APPLY_FAILED",
      publicMessage:
        `This change was not applied, because another table differs from what was recorded ` +
        `for it: ${drifted.join("; ")}. Bring that table in step first, by applying its own ` +
        `change in its editor or running \`nextly db:sync\`, then save this change again.`,
      logContext: { collection: slug, drifted },
    });
  }
  // What a refused apply tells the admin is the only account of it they get.
  return new NextlyError({
    code: "NEXTLY_MIGRATION_APPLY_FAILED",
    publicMessage: message,
    ...(error.code === "PRECONDITION_FAILED" && isValidationData(error.details)
      ? { publicData: error.details }
      : {}),
  });
}

/** Whether a refused precondition's payload is the validation errors, each by path and code. */
function isValidationData(data: unknown): data is ValidationPublicData {
  if (data === null || typeof data !== "object" || !("errors" in data)) {
    return false;
  }
  const { errors } = data;
  return (
    Array.isArray(errors) &&
    errors.every(
      (e: unknown) =>
        e !== null &&
        typeof e === "object" &&
        "path" in e &&
        typeof e.path === "string" &&
        "code" in e &&
        typeof e.code === "string" &&
        "message" in e &&
        typeof e.message === "string"
    )
  );
}

/** `desired` with this collection's fields replaced, as a new schema the pipeline has not seen. */
function withFields(
  desired: DesiredSchema,
  slug: string,
  fields: readonly FieldDefinition[]
): DesiredSchema {
  return {
    ...desired,
    collections: {
      ...desired.collections,
      [slug]: {
        ...desired.collections[slug],
        fields: fields as DesiredCollection["fields"],
      },
    },
  };
}

/**
 * A SQLite table rebuild an earlier apply was stopped in the middle of, finished or undone before
 * anything reads the live schema: the push would otherwise meet the rebuild's copy as a table of
 * its own. What it did is logged, for whoever later wonders where a table went.
 */
async function recoverSqliteRebuilds(
  adapter: SchemaChangeDeps["adapter"],
  desired: DesiredSchema,
  slug: string
): Promise<void> {
  if (adapter.dialect !== "sqlite") return;
  const recovered = await recoverInterruptedSqliteRebuilds(
    adapter.getDrizzle(),
    expectedCollectionColumns(desired, adapter.dialect)
  );
  const logger = getLoggerFromDI() ?? consoleLogger;
  for (const line of recovered) {
    logger.warn(`Before applying the change to "${slug}": ${line}.`, {
      collection: slug,
    });
  }
}

/**
 * The fields the change adds over rows, filled: the first push added each column, optional, so
 * it holds NULL; it is filled with its bound value, a Required field's or a stated default's, and
 * where one is Required, `push` applies the fields as the change states them.
 */
async function fillAddedFields(args: {
  adapter: SchemaChangeDeps["adapter"];
  tableName: string;
  fills: readonly { field: string; value: unknown; required: boolean }[];
  push: () => Promise<ApplyResult>;
}): Promise<ApplyResult | undefined> {
  if (args.fills.length === 0) return undefined;
  const { adapter, tableName } = args;
  const db = adapter.getDrizzle();
  for (const { field, value } of args.fills) {
    const column = sql.identifier(toSnakeCase(field));
    await runStatement(
      db,
      adapter.dialect,
      sql`UPDATE ${sql.identifier(tableName)} SET ${column} = ${value} WHERE ${column} IS NULL`
    );
  }
  // Made Required once filled, where one of them is; an optional one is done.
  return args.fills.some(fill => fill.required) ? args.push() : undefined;
}

/** `fields` with the named ones optional, for a push that adds them before they are filled. */
function withFillsOptional(
  fields: readonly FieldDefinition[],
  fills: readonly { field: string; required: boolean }[]
): FieldDefinition[] {
  const filled = new Set(
    fills.filter(fill => fill.required).map(fill => fill.field)
  );
  return fields.map(field =>
    filled.has(field.name) ? { ...field, required: false } : field
  );
}

/**
 * On turning translation off, `fields` with the formerly translated ones' Required and Unique
 * held back, or undefined when nothing is held: their columns reach the main table empty and are
 * filled by the companion's restore, so a setting applied with the column would refuse it.
 */
function translatedSettingsDeferred(
  oldFields: readonly FieldDefinition[],
  fields: readonly FieldDefinition[],
  wasLocalized: boolean,
  isLocalized: boolean
): FieldDefinition[] | undefined {
  if (!wasLocalized || isLocalized) return undefined;
  const translated = new Set(resolveLocalizedFieldNames([...oldFields], true));
  const deferred = withoutLeavingConstraints(fields, translated);
  return deferred.some((field, index) => field !== fields[index])
    ? deferred
    : undefined;
}

/**
 * Where the change's collection kept, and keeps, its translatable values and how each language
 * publishes (`translationLayoutChange`): the one derivation every step of the apply reads.
 */
function layoutOf(change: CollectionSchemaChange): TranslationLayoutChange {
  return translationLayoutChange({
    wasLocalized: change.wasLocalized,
    isLocalized: change.isLocalized,
    wasStatus: change.wasStatus,
    hasStatus: change.status,
  });
}

/**
 * Whether the change's collection kept, and keeps, its translatable values per language: the
 * storage answer to its translation flags before and after.
 */
function storedPerLanguage(change: CollectionSchemaChange): {
  wasLocalized: boolean;
  isLocalized: boolean;
} {
  const layout = layoutOf(change);
  return { wasLocalized: layout.wasStored, isLocalized: layout.isStored };
}

/** `applyCollectionSchemaChange`'s work, run while this context holds the schema lock. */
async function applyHoldingSchemaLock(
  change: CollectionSchemaChange
): Promise<Extract<ApplyResult, { success: true }>> {
  const { slug, collection, fields } = change;
  // Where its translatable values were and are stored, which every step below decides from: per
  // language when it is translated, or always under per-language storage, where turning
  // translation on or off moves nothing.
  const { wasLocalized, isLocalized } = storedPerLanguage(change);
  const { tableName } = collection;
  const deps = requireSchemaChangeDeps(slug);
  const { adapter } = deps;
  const companionRename = await checkCollectionTranslationChange(change);

  // The FULL desired schema (collections, singles and field groups), so drizzle-kit sees every
  // managed table: without the others, tables of other entity types in the live database are
  // absent from the desired snapshot and are offered as rename candidates for this collection.
  const desired = await buildFullDesiredSchema();
  const changed = changeApply(change, deps);
  const { promptDispatcher, defaultLocale } = changed;
  // Every push below, the settings push and the companion's included, tells the caller once it
  // may have changed the database; the checks before them change nothing. A failed one changed
  // nothing where it stopped at its first question, asked before any statement.
  const landing = landingPush(changed.apply, adapter.dialect, changed.watch);
  const apply: ApplyDesired = async (...args) => {
    try {
      return await landing.push(...args);
    } finally {
      if (landing.landed()) change.onLanded?.();
    }
  };

  const oldFields = (collection.fields ?? []) as unknown as FieldDefinition[];
  // A column made unique over entries that already repeat a value is refused before anything
  // runs, naming the field and how many values repeat.
  await refuseUniqueOverRepeats({
    adapter,
    tableName,
    oldFields,
    newFields: fields,
    wasLocalized,
    isLocalized,
    renames: change.renameResolutions,
    fills: change.fills ?? [],
  });
  // A Required or Unique field leaving translation is pushed without its setting first, and the
  // setting is pushed once the companion transition has copied its values in, before its companion
  // column is dropped.
  //
  // Turning translation off moves every translated field onto the main table at once: their
  // columns are added without the settings too, filled by the companion's restore, and given
  // them by the same second push.
  const settingsDeferred =
    fieldsWithLeavingSettingsDeferred({
      oldFields,
      newFields: fields,
      wasLocalized,
      isLocalized,
      renamed: companionRename,
    }) ??
    translatedSettingsDeferred(oldFields, fields, wasLocalized, isLocalized);
  const settled = settingsDeferred ?? fields;
  const fills = change.fills ?? [];

  // This collection as the change leaves it, over any registry entry for the same slug, with a
  // Required field it adds over rows optional until it is filled.
  desired.collections[slug] = {
    slug,
    tableName,
    fields: withFillsOptional(settled, fills) as DesiredCollection["fields"],
    status: change.status,
    // The translatable columns live in the companion, provisioned below, so the push omits them
    // from the main table.
    localized: isLocalized,
    // Authored in the Schema Builder.
    builderOwned: true,
    recordedFields: recordedFieldsOf(collection),
  };

  await recoverSqliteRebuilds(adapter, desired, slug);
  // An index the change declares whose name another index already holds is refused before
  // anything changes, naming it.
  await refuseIndexNamesTaken(adapter, desired.collections[slug]);
  // Nor may the translations table's reconcile below take what another owner built there.
  await refuseCompanionTakingOthersElements(change, companionRename);

  // The person's answers for fields kept per language that the change makes required. A delete of
  // too many entries among them is refused here, before anything changes.
  const answers: PushAnswers = {
    tableName,
    localized: change.isLocalized,
    oldFields,
    newFields: fields,
    eventResolutions: change.eventResolutions,
    legacy: change.legacyResolutions,
    fills: change.fills,
    rowFills: undefined,
    renameResolutions: change.renameResolutions,
  };
  await refusePerLanguageDeletes(
    { db: adapter.getDrizzle(), dialect: adapter.dialect },
    answers
  );

  await archiveCollectionFieldsLeavingTranslation(change, companionRename);

  const result = await apply(desired, "ui", { promptChannel: "auto" });
  if (!result.success) {
    throw refusedApply(slug, promptDispatcher.drifted, result.error);
  }
  const filled = await fillAddedFields({
    adapter,
    tableName,
    fills,
    push: () =>
      apply(withFields(desired, slug, settled), "ui", {
        promptChannel: "auto",
      }),
  });
  if (filled !== undefined && !filled.success) {
    throw refusedApply(slug, promptDispatcher.drifted, filled.error);
  }

  // The push excludes companion `_locales` tables from its diff: the localization layer owns
  // them. So the companion is reconciled here for any localization change, in this process.
  if (wasLocalized || isLocalized) {
    await reconcileCompanion({
      change,
      adapter,
      oldFields,
      companionRename,
      defaultLocale,
      // Added to the companion, with their values, by the apply before its drop.
      joinedBefore: movedOnto(result, tableName),
      // The settings the first push left off, once the shared columns hold the default language's
      // values, and only then the leaving fields' companion columns dropped. A new desired schema
      // rather than an edit of the first: the pipeline keeps the last one it applied, by
      // reference, to skip a push that changes nothing.
      settleLeaving: settingsDeferred
        ? leavingSettingsStep({
            adapter,
            entity: slug,
            tableName,
            builtBy: "collection",
            oldFields,
            newFields: fields,
            renamed: companionRename,
            push: () =>
              apply(withFields(desired, slug, fields), "ui", {
                promptChannel: "auto",
              }),
          })
        : undefined,
    });
  }
  // The answers for fields kept per language, which the push's own questions, asked of the main
  // table's columns, never reach: settled on the translations table's default-language rows once it
  // is in step, so a field the change adds has its column there. The same statements the save's
  // migration file carries for them.
  await settleKeptPerLanguage(
    {
      db: adapter.getDrizzle(),
      dialect: adapter.dialect,
      entity: "collection",
    },
    answers
  );
  // The unique index a field that stops being unique still has under a name the push does not
  // declare, as an older table carries, or one an earlier save took on as the field's: dropped,
  // so the column is no longer held unique while the change records it is not.
  await dropUniquenessLeftOn(
    adapter,
    desired.collections[slug],
    oldFields,
    fields,
    renamedFieldsOf(change.renameResolutions)
  );
  return result;
}

/** The answer on a translated field's rename (`resolveCompanionRename`), or that there is none. */
type CollectionCompanionRename = Awaited<
  ReturnType<typeof resolveCompanionRename>
>;

/**
 * The checks a collection's change makes over its translations before anything changes, on either
 * road it takes, its push or its own migration file: turning translation off drops each language's
 * own publish state, which loses nothing only where it is the entry's; the answer on a translated
 * field's rename, refused where it does not say; and a translated field renamed and switched, or
 * retyped, at once. The rename answered is returned, which the road carries the companion's values
 * under.
 */
async function checkCollectionTranslationChange(
  change: CollectionSchemaChange
): Promise<CollectionCompanionRename> {
  const { slug, collection, fields } = change;
  const { wasLocalized, isLocalized } = storedPerLanguage(change);
  const { tableName } = collection;
  const { adapter } = requireSchemaChangeDeps(slug);
  const dialect = adapter.dialect;
  if (layoutOf(change).languagesMustAgreeWithEntry) {
    await assertLanguageStatesAgreeWithEntry(adapter, {
      kind: "collection",
      slug,
      tableName,
    });
  }
  const oldFields = (collection.fields ?? []) as unknown as FieldDefinition[];
  const companionRename = await resolveCompanionRename(
    change.renameResolutions,
    {
      tableName,
      oldFields,
      newFields: fields,
      wasLocalized,
      isLocalized,
      dialect,
      builtBy: "collection",
    }
  );
  // A translated relation renamed and switched at once is refused: the companion's rename
  // carries its values as they are.
  refuseCompanionRenameSwitch({
    rename: companionRename,
    oldFields,
    newFields: fields,
    subject: `Collection '${slug}'`,
  });
  // A translated field renamed and retyped at once: the companion's rename carries each language's
  // value to the new name, which neither road pairs on its own. A rename is offered only between
  // fields of one type and one storage today, so none carries a type change; were one offered
  // across a type change, it is judged here, over the companion's values, before anything runs.
  if (companionRename) {
    await refuseFieldTypeChanges(adapter.getDrizzle(), dialect, {
      label: entityLabel("collection", slug),
      table: tableName,
      translationsTable: `${tableName}_locales`,
      ...perLanguageBefore({ localized: wasLocalized }, tableName, oldFields),
      ...perLanguageAfter({ localized: isLocalized }, fields),
      previous: fieldsStoredOnRow(oldFields).filter(
        field => field.name === companionRename.from
      ),
      next: fieldsStoredOnRow(fields).filter(
        field => field.name === companionRename.to
      ),
      renamed: new Map([[companionRename.from, companionRename.to]]),
      builtBy: builtByFor("collection", true),
    });
  }
  return companionRename;
}

/**
 * A field leaving translation's own preconditions, and its values kept in the archive, before
 * either road alters anything (`archiveFieldsLeavingTranslation`).
 */
async function archiveCollectionFieldsLeavingTranslation(
  change: CollectionSchemaChange,
  companionRename: CollectionCompanionRename,
  /** `judgeOnly`: every refusal asked, nothing archived (`archiveFieldsLeavingTranslation`). */
  options: { judgeOnly?: boolean } = {}
): Promise<void> {
  const { wasLocalized, isLocalized } = storedPerLanguage(change);
  const { adapter } = requireSchemaChangeDeps(change.slug);
  await archiveFieldsLeavingTranslation({
    builtBy: "collection",
    renamed: companionRename,
    tableName: change.collection.tableName,
    defaultLocale: appLocalization()?.defaultLocale ?? "en",
    languageOrder: appLanguageOrder(),
    adapter,
    entity: change.slug,
    kind: "collection",
    oldFields: (change.collection.fields ?? []) as unknown as FieldDefinition[],
    newFields: change.fields,
    wasLocalized,
    isLocalized,
    // Each road refuses a main-table column drop its answers did not confirm.
    mainDropsConfirmed: true,
    ...(options.judgeOnly === true ? { judgeOnly: true } : {}),
  });
}

/**
 * Whether a collection's change is one only its push applies, rather than the migration file its
 * save writes: the rule a Single's and a field group's saves ask (`pushCarriesValues`), over the
 * collection's own table, where its translatable values are stored, and the rename answers. A
 * change that fills the rows already there with a value (`fills`: a Required field added over
 * rows, or one with a stated default) carries that value, so it keeps the push, which adds the
 * column optional, fills it, and only then makes it Required (`fillAddedFields`).
 */
async function collectionChangeCarriesValues(
  change: CollectionSchemaChange,
  companionRename: CollectionCompanionRename
): Promise<boolean> {
  if ((change.fills?.length ?? 0) > 0) return true;
  const { adapter } = requireSchemaChangeDeps(change.slug);
  const dialect = adapter.dialect;
  const { tableName } = change.collection;
  const { wasLocalized, isLocalized } = storedPerLanguage(change);
  const { introspectLiveSnapshot } = await import(
    "../pipeline/diff/introspect-live"
  );
  return pushCarriesValues({
    oldFields: (change.collection.fields ?? []) as unknown as FieldDefinition[],
    newFields: change.fields,
    wasStored: wasLocalized,
    isStored: isLocalized,
    renamed: companionRename,
    liveTable: async () =>
      (await introspectLiveSnapshot(adapter.getDrizzle(), dialect, [tableName]))
        .tables[0],
    columnOf: field => getColumnDescriptor(field, dialect, "collection"),
    renames: renamedFieldsOf(change.renameResolutions),
  });
}

/**
 * The companion brought in step after the collection's own migration file ran, where its
 * translatable values are stored per language before or after the change: the file changes the
 * main table, and the translations table is planned from what the database then holds, as the
 * push road plans it after its push. A setting a field leaving translation takes is not settled
 * here: such a change keeps the push (`collectionChangeCarriesValues`).
 */
async function reconcileCollectionCompanionAfterFile(
  change: CollectionSchemaChange,
  companionRename: CollectionCompanionRename
): Promise<void> {
  const { wasLocalized, isLocalized } = storedPerLanguage(change);
  if (!wasLocalized && !isLocalized) return;
  const { adapter } = requireSchemaChangeDeps(change.slug);
  await reconcileCompanion({
    change,
    adapter,
    oldFields: (change.collection.fields ?? []) as unknown as FieldDefinition[],
    companionRename,
    defaultLocale: appLocalization()?.defaultLocale ?? "en",
    joinedBefore: [],
    settleLeaving: undefined,
  });
}

/** What the companion transition of a change is planned from. */
interface CompanionPlanInputs {
  change: CollectionSchemaChange;
  adapter: SchemaChangeDeps["adapter"];
  oldFields: FieldDefinition[];
  companionRename: CollectionCompanionRename;
  defaultLocale: string;
  /** The fields the road added to the companion, with their values, before its drop. */
  joinedBefore: string[];
  /** Whether the leaving fields' column drops wait for their settings (`settleLeaving`). */
  holdLeavingDrops: boolean;
}

/**
 * The companion transition `reconcileCompanion` runs for a change, planned from the translations
 * table as this database holds it now. One plan for the reconcile and for the check that judges
 * its drops before any statement of the change (`refuseCompanionTakingOthersElements`).
 */
async function companionPlanOf(
  args: CompanionPlanInputs
): Promise<ReturnType<typeof buildCompanionTransitionStatements>> {
  const { change, adapter, oldFields } = args;
  const { slug, fields } = change;
  const { wasLocalized, isLocalized } = storedPerLanguage(change);
  const { tableName } = change.collection;
  const companionExists = await adapter.tableExists(`${tableName}_locales`);
  const companionHasStatus =
    companionExists && wasLocalized && isLocalized
      ? await companionHasStatusColumn(adapter, `${tableName}_locales`)
      : undefined;
  return buildCompanionTransitionStatements({
    // The companion mirrors the main table, which the Schema Builder's collection creator made.
    builtBy: "collection" as const,
    slug,
    kind: "collection",
    tableName,
    dialect: adapter.dialect,
    defaultLocale: args.defaultLocale,
    languageOrder: appLanguageOrder(),
    // The companion's own `_status`, after and before this apply: under per-language storage
    // only where each language publishes on its own, otherwise the Draft/Published flag. The
    // one before decides whether main carried `status` and the companion `_status`.
    status: layoutOf(change).isPublishedPerLanguage,
    wasLocalized,
    isLocalized,
    wasStatus: layoutOf(change).wasPublishedPerLanguage,
    statusFromEntryInEveryLanguage:
      layoutOf(change).statusFromEntryInEveryLanguage,
    oldFields,
    newFields: fields,
    companionExists,
    companionHasStatus,
    joinedBefore: args.joinedBefore,
    renamed: args.companionRename ?? undefined,
    holdLeavingDrops: args.holdLeavingDrops,
    // What this database holds now, so a re-apply after a part-applied one finishes it.
    ...(await liveCompanionShape(adapter, {
      tableName,
      oldFields,
      newFields: fields,
      builtBy: "collection",
      companionExists,
    })),
  });
}

/**
 * The companion brought in step with the main table the road left, and the leaving fields'
 * settings pushed once their values are shared (`settleLeaving`).
 */
async function reconcileCompanion(
  args: Omit<CompanionPlanInputs, "holdLeavingDrops"> & {
    settleLeaving: Parameters<
      typeof applyCompanionTransition
    >[0]["settleLeaving"];
  }
): Promise<void> {
  const { change, adapter } = args;
  const { slug, fields } = change;
  const { tableName } = change.collection;
  try {
    const plan = await companionPlanOf({
      ...args,
      holdLeavingDrops: args.settleLeaving !== undefined,
    });
    await applyCompanionTransition({
      adapter,
      plan,
      settleLeaving: args.settleLeaving,
      kind: "collection",
      slug,
      tableName,
      renamed: args.companionRename,
      newFields: fields,
    });
  } catch (err) {
    // A refused setting and a busy-table stop are passed on as they are. Anything else: the
    // main-table apply already committed, so this is surfaced loudly rather than leaving the
    // collection half-migrated in silence.
    throw companionReconcileFailure(err, {
      op: "companionReconcile",
      slug,
      note: "main table updated but localized companion out of sync; re-apply to retry",
    });
  }
}

/**
 * Refuse, before any statement of the change, what its companion reconcile would drop where
 * another owner built on it (`removed-elements.ts`): a removed field's per-language column, or the
 * translations table itself. The reconcile runs once the main table has changed, so its drops are
 * judged here, from the plan it runs (`companionPlanOf`), read as the data-loss consent reads a
 * file's statements.
 */
async function refuseCompanionTakingOthersElements(
  change: CollectionSchemaChange,
  companionRename: CollectionCompanionRename
): Promise<void> {
  const { wasLocalized, isLocalized } = storedPerLanguage(change);
  if (!wasLocalized && !isLocalized) return;
  const { adapter } = requireSchemaChangeDeps(change.slug);
  const oldFields = (change.collection.fields ??
    []) as unknown as FieldDefinition[];
  const plan = await companionPlanOf({
    change,
    adapter,
    oldFields,
    companionRename,
    defaultLocale: appLocalization()?.defaultLocale ?? "en",
    joinedBefore: [],
    holdLeavingDrops: false,
  });
  await refuseCompanionPlanTakingOthersElements({
    adapter,
    plan,
    kind: "collection",
    slug: change.slug,
    oldFields,
  });
}

/**
 * The drops of `change`'s removed translated fields, run on the transaction the caller has open, for
 * a change whose translations step would do nothing else; undefined for any other, whose step runs
 * after the file. The file's transaction then holds the count, the drop and the registry row
 * together: all of it lands, or none. The step still follows the file, and finds the columns gone.
 *
 * Nothing else: the step plans nothing for the fields as they stand, and for the change it plans
 * exactly what removing those fields alone would. Never on MySQL, which commits each schema
 * statement as it runs.
 */
async function removedTranslationsDrops(
  change: CollectionSchemaChange,
  companionRename: CollectionCompanionRename
): Promise<(() => Promise<void>) | undefined> {
  const { adapter } = requireSchemaChangeDeps(change.slug);
  const { wasLocalized, isLocalized } = storedPerLanguage(change);
  if (adapter.dialect === "mysql" || !wasLocalized || !isLocalized) {
    return undefined;
  }
  const oldFields = (change.collection.fields ??
    []) as unknown as FieldDefinition[];
  const kept = new Set(change.fields.map(field => field.name));
  const left = oldFields.filter(field => kept.has(field.name));
  if (left.length === oldFields.length || companionRename) return undefined;
  const planFor = (fields: FieldDefinition[]) =>
    companionPlanOf({
      change: { ...change, fields },
      adapter,
      oldFields,
      companionRename,
      defaultLocale: appLocalization()?.defaultLocale ?? "en",
      joinedBefore: [],
      holdLeavingDrops: false,
    });
  const planned = await planFor(change.fields);
  const removing = await planFor(left);
  const standing = await planFor(oldFields);
  if (
    planned.statements.length === 0 ||
    planned.needsArchive ||
    standing.statements.length > 0 ||
    !isDeepStrictEqual(planned, removing)
  ) {
    return undefined;
  }
  return async () => {
    // A precondition: the transaction below joins the one the calling flow is inside, the file's,
    // through the adapter (`joinableFrame`), as the registry rows written with a file do
    // (`writesInFileTransaction`). With none open it would commit on its own, whatever the file and
    // the registry row then did.
    if (!adapter.inTransaction()) {
      throw NextlyError.internal({
        logContext: {
          reason: "translated columns dropped outside their file's transaction",
          slug: change.slug,
        },
      });
    }
    await adapter.transaction(async tx => {
      for (const statement of planned.statements) await tx.execute(statement);
    });
  };
}

/**
 * Every collection table the desired schema manages, with the columns it is meant to have: what a
 * rebuild of it creates, so the SQLite recovery can tell its copy from another owner's table.
 */
function expectedCollectionColumns(
  desired: { collections: Record<string, DesiredCollection> },
  dialect: Parameters<typeof desiredCollectionTable>[1]
): ReadonlyMap<string, ReadonlySet<string>> {
  return new Map(
    Object.values(desired.collections).map(collection => {
      const table = desiredCollectionTable(collection, dialect);
      return [
        table.name,
        new Set(table.columns.map(column => column.name)),
      ] as const;
    })
  );
}

/**
 * This collection as a change that runs its own migration file leaves it, as the push states it
 * for its own checks (`desired.collections[slug]`): its fields as the file writes them, its
 * Draft/Published state and its translation.
 */
function collectionAsFileLeavesIt(
  change: CollectionSchemaChange
): DesiredCollection {
  const { isLocalized } = storedPerLanguage(change);
  return {
    slug: change.slug,
    tableName: change.collection.tableName,
    fields: change.fields as DesiredCollection["fields"],
    status: change.status,
    localized: isLocalized,
    // Authored in the Schema Builder.
    builderOwned: true,
    recordedFields: recordedFieldsOf(change.collection),
  };
}

/**
 * The push's index-name precondition (`refuseIndexNamesTaken`), asked of a change that runs its
 * own migration file before anything is written: the file's `CREATE ... INDEX IF NOT EXISTS` skips
 * a name another index already holds, so the field would be recorded unique, or indexed, while
 * nothing enforces it.
 */
async function refuseCollectionIndexNamesTaken(
  change: CollectionSchemaChange
): Promise<void> {
  const { adapter } = requireSchemaChangeDeps(change.slug);
  await refuseIndexNamesTaken(adapter, collectionAsFileLeavesIt(change));
}

/**
 * Which road a collection's change takes in development, and what it does around its own
 * migration file where that file rather than the push carries it: one answer for every save of a
 * collection's fields, the schema dialog's and a collection update's alike, so the two roads
 * cannot come to differ by caller.
 */
export interface CollectionFileRoad {
  /**
   * The checks the change makes over its translations (`checkCollectionTranslationChange`), asked
   * once: the rename they answer carries the companion's values on either road.
   */
  companionRename: () => Promise<CollectionCompanionRename>;
  /** Whether only the push applies the change (`collectionChangeCarriesValues`). */
  pushCarriesValues: () => Promise<boolean>;
  /**
   * Whether a collection update's change runs its own file rather than the push: only where the
   * collection stores nothing per language before or after (`registryInFile`), no field stops
   * being unique, and the push carries no values. A translated collection's update keeps the push,
   * whose companion steps the file road does not yet match. So does one turning a field's Unique
   * off: the push drops a unique index the field still has under a name it did not declare, which
   * the file does not carry.
   */
  updateRunsFile: () => Promise<boolean>;
  /**
   * Whether the caller's registry write joins the file's own transaction (`inLastTransaction`):
   * not where the translations table is brought in step after the file (`after`), as the row would
   * then record the change before that step holds it (`registryInFileTransaction`), unless that
   * transaction does all the step would (`inFile`).
   */
  registryInFile: boolean;
  /**
   * The preconditions the push asks before it changes anything, asked before anything is
   * written: an index name the change declares that another index holds, and a field leaving
   * translation's own.
   */
  judge: () => Promise<void>;
  /** What is written ahead of the file, once every check has passed: a field leaving translation's archive. */
  before: () => Promise<void>;
  /**
   * What the file's own transaction does of `after`, its registry row with it
   * (`removedTranslationsDrops`); undefined where `after` does all of it.
   */
  inFile: () => Promise<(() => Promise<void>) | undefined>;
  /**
   * What the file does not reach, done as the push does it once it has run: the translations table
   * brought in step. A unique index a field that stops being unique still has under a name the file
   * did not declare is not dropped here: the file does not carry that drop, so a database the file
   * is replayed on keeps the index, and this one keeps it too.
   */
  after: () => Promise<void>;
}

/**
 * `change` as the steps ahead of its file and inside it judge its translations table: without the
 * fields it moves (`withoutMovedFields`), whose text its own statements carry. Read from the
 * definitions, a moved field would be a translated field removed, whose column is dropped a second
 * time, and a group it leaves with no text one whose text is lost; the step after the file reads
 * the table as the file left it, and takes the change as it is.
 */
function judgedWithoutMoves(
  change: CollectionSchemaChange
): CollectionSchemaChange {
  if (change.moves === undefined || change.moves.length === 0) return change;
  const { before, after } = withoutMovedFields(
    {
      before: (change.collection.fields ?? []) as unknown as FieldDefinition[],
      after: change.fields,
    },
    change.moves
  );
  return {
    ...change,
    collection: { ...change.collection, fields: before },
    fields: after,
  };
}

/** The road of `change` (`CollectionFileRoad`). */
export function collectionFileRoad(
  change: CollectionSchemaChange
): CollectionFileRoad {
  const judged = judgedWithoutMoves(change);
  let checked: Promise<CollectionCompanionRename> | undefined;
  const companionRename = () =>
    (checked ??= checkCollectionTranslationChange(judged));
  const { wasLocalized, isLocalized } = storedPerLanguage(change);
  const pushCarriesValues = async () =>
    collectionChangeCarriesValues(change, await companionRename());
  const registryInFile = registryInFileTransaction({
    wasStored: wasLocalized,
    isStored: isLocalized,
  });
  return {
    companionRename,
    pushCarriesValues,
    updateRunsFile: async () =>
      registryInFile &&
      fieldsStoppingUnique(
        (change.collection.fields ?? []) as unknown as FieldDefinition[],
        change.fields,
        renamedFieldsOf(change.renameResolutions)
      ).length === 0 &&
      !(await pushCarriesValues()),
    registryInFile,
    judge: async () => {
      // A move whose group starts or stops keeping other text in the same save is told so, before
      // the translations steps below refuse the same save for the text they see left behind.
      refuseTranslatedMovesBeside({
        before: (change.collection.fields ??
          []) as unknown as FieldDefinition[],
        after: change.fields,
        moves: change.moves ?? [],
        localized: layoutOf(change).isStored,
      });
      await refuseCollectionIndexNamesTaken(change);
      await refuseCompanionTakingOthersElements(
        judged,
        await companionRename()
      );
      await archiveCollectionFieldsLeavingTranslation(
        judged,
        await companionRename(),
        { judgeOnly: true }
      );
    },
    before: async () =>
      archiveCollectionFieldsLeavingTranslation(
        judged,
        await companionRename()
      ),
    inFile: async () =>
      removedTranslationsDrops(judged, await companionRename()),
    after: async () =>
      reconcileCollectionCompanionAfterFile(change, await companionRename()),
  };
}

/**
 * Refuse creating a Builder collection whose indexes would take a name held elsewhere
 * (`refuseIndexNamesTaken`). Its table doesn't exist yet, so only names held beyond it can be in
 * the way, and the create's `CREATE ... IF NOT EXISTS` would skip them. A precondition the create
 * asks before its migration runs, against the adapter the create itself runs on (a standalone
 * container's, say), never one looked up elsewhere.
 */
export async function refuseNewCollectionIndexNamesTaken(
  adapter: NonNullable<ReturnType<typeof getAdapterFromDI>>,
  collection: {
    slug: string;
    tableName: string;
    fields: readonly unknown[];
    localized?: boolean;
  }
): Promise<void> {
  await refuseIndexNamesTaken(adapter, {
    slug: collection.slug,
    tableName: collection.tableName,
    fields: [...collection.fields] as DesiredCollection["fields"],
    localized: collection.localized === true,
    // Authored in the Schema Builder.
    builderOwned: true,
  });
}

/**
 * Refuse a change that declares an index under a name another index already holds: one of the
 * table's own, on other columns or with another uniqueness, or, where the dialect shares index
 * names beyond one table, any object elsewhere under that name (`readNameHoldersElsewhere`). The
 * push creates an index only where its name is free, so the field would be recorded unique, or
 * indexed, while the index under that name enforces something else, or nothing on this table. A
 * precondition, read from the live database before anything changes, against the indexes the
 * push itself declares.
 */
async function refuseIndexNamesTaken(
  adapter: NonNullable<ReturnType<typeof getAdapterFromDI>>,
  collection: DesiredCollection
): Promise<void> {
  const { tableName } = collection;
  const db = adapter.getDrizzle();
  // A collection created by this save has no table, and so no indexes of its own yet; names held
  // elsewhere are still checked below, since a new table's indexes take them too.
  const exists = await adapter.tableExists(tableName);
  const [covers, uniqueness] = exists
    ? await Promise.all([
        readIndexColumns(db, adapter.dialect, tableName),
        readIndexUniqueness(db, adapter.dialect, tableName),
      ])
    : [new Map<string, string[]>(), new Map<string, { unique: boolean }>()];
  const declared =
    desiredCollectionTable(collection, adapter.dialect).indexes ?? [];
  // Typed once, so the branch that cannot read the index's columns (`live: null`) and the
  // branch that can (`live: string[]`) yield one element type.
  type Taken = { index: (typeof declared)[number]; live: string[] | null };
  const taken = declared.flatMap((index): Taken[] => {
    if (index.columns.length === 0 || !uniqueness.has(index.name)) return [];
    // An index under the name that does not stand on whole columns (partial, on an expression,
    // a MySQL prefix, or invalid) is not described by its columns, but it still holds the name:
    // the push's CREATE INDEX IF NOT EXISTS would skip it and enforce nothing.
    const live = covers.get(index.name) ?? null;
    if (live === null) return [{ index, live }];
    const sameColumns =
      live.length === index.columns.length &&
      live.every((column, i) => column === index.columns[i]);
    const sameUniqueness =
      (uniqueness.get(index.name)?.unique === true) === index.unique;
    return sameColumns && sameUniqueness ? [] : [{ index, live }];
  });
  // A name this table's indexes don't hold under that exact spelling may still be held elsewhere.
  const unheld = declared.filter(
    index => index.columns.length > 0 && !uniqueness.has(index.name)
  );
  const elsewhere = await readNameHoldersElsewhere(
    db,
    adapter.dialect,
    tableName,
    unheld.map(index => index.name)
  );
  const heldElsewhere = [
    ...unheld.flatMap(index => {
      const holder = elsewhere.get(index.name);
      return holder ? [{ index, holder }] : [];
    }),
    ...(await companionUniqueNamesHeld(adapter, collection)),
  ];
  if (taken.length === 0 && heldElsewhere.length === 0) return;
  throw NextlyError.validation({
    errors: [
      ...heldElsewhere.map(({ index, holder }) => ({
        path: `fields.${index.columns[0]}`,
        code: "INDEX_NAME_TAKEN",
        message:
          `The database already has ${holder.type === "index" ? "an index" : `a ${holder.type}`} ` +
          `"${holder.name}"${holder.table === null ? "" : ` on ${holder.table}`}, holding the name ` +
          `this change's ${index.unique ? "unique " : ""}index on ${index.columns.join(", ")} takes. ` +
          "Remove or rename it first, then save again.",
      })),
      ...taken.map(({ index, live }) => ({
        path: `fields.${index.columns[0]}`,
        code: "INDEX_NAME_TAKEN",
        message:
          `The table already has an index "${index.name}" ` +
          (live === null
            ? "that is partial, on an expression or on part of a column"
            : `on ${live.join(", ")}`) +
          `, under the name this change's ${index.unique ? "unique " : ""}index on ` +
          `${index.columns.join(", ")} takes. Remove that index first, then save again.`,
      })),
    ],
    logContext: {
      tableName,
      indexes: taken.map(({ index, live }) => ({ name: index.name, live })),
      heldElsewhere: heldElsewhere.map(({ index, holder }) => ({
        name: index.name,
        holder,
      })),
    },
  });
}

/**
 * The per-language unique indexes a translated collection's unique translated fields take on its
 * `<table>_locales` companion, whose names are held elsewhere (`readNameHoldersElsewhere`): the
 * companion reconcile creates them with `IF NOT EXISTS` too, so a held name would leave the field
 * recorded unique with nothing enforcing it. Each is described as an index on its column.
 */
async function companionUniqueNamesHeld(
  adapter: NonNullable<ReturnType<typeof getAdapterFromDI>>,
  collection: DesiredCollection
): Promise<
  {
    index: { name: string; columns: string[]; unique: boolean };
    holder: NameHolder;
  }[]
> {
  if (collection.localized !== true) return [];
  const companionTable = `${collection.tableName}_locales`;
  const wanted = uniqueTranslatedColumns({
    // Only a named field has a column; a group's name is optional, and an unnamed one holds none.
    fields: collection.fields.filter(
      (f): f is typeof f & { name: string } => typeof f.name === "string"
    ),
    entityLocalized: true,
    dialect: adapter.dialect,
    builtBy: builtByFor("collection", collection.builderOwned),
  }).map(({ column }) => ({
    name: companionUniqueIndexName(companionTable, column),
    columns: [column],
    unique: true,
  }));
  if (wanted.length === 0) return [];
  const held = await readNameHoldersElsewhere(
    adapter.getDrizzle(),
    adapter.dialect,
    companionTable,
    wanted.map(index => index.name)
  );
  return wanted.flatMap(index => {
    const holder = held.get(index.name);
    return holder ? [{ index, holder }] : [];
  });
}

/**
 * Drop the single-column unique index still covering a column whose field stops being unique.
 * The push drops the index it declared; one under another name, as an older table carries it, or
 * an earlier save took on as the field's, is the column's other uniqueness. A composite index is
 * never touched: it is not the field's.
 */
/**
 * The fields a change keeps, by name or under a rename it makes (`renames`, by column), that stop
 * being unique: a field renamed in the same save keeps whatever unique index its column had, which
 * follows the column to its new name. Asked of the fields stored on the row (`fieldsStoredOnRow`):
 * a group with no name has no column and no name of its own, and the fields it holds are the
 * row's.
 */
function fieldsStoppingUnique(
  oldFields: readonly FieldDefinition[],
  newFields: readonly FieldDefinition[],
  renames: ReadonlyArray<{ from: string; to: string }>
): FieldDefinition[] {
  const before = fieldsStoredOnRow(oldFields);
  return fieldsStoredOnRow(newFields).filter(field => {
    if (field.unique === true) return false;
    const column = toSnakeCase(field.name);
    const from = renames.find(rename => rename.to === column)?.from ?? column;
    return before.some(
      old => old.unique === true && toSnakeCase(old.name) === from
    );
  });
}

async function dropUniquenessLeftOn(
  adapter: NonNullable<ReturnType<typeof getAdapterFromDI>>,
  collection: DesiredCollection,
  oldFields: readonly FieldDefinition[],
  newFields: readonly FieldDefinition[],
  /** The renames the change makes, by column, under which a field keeps its column's index. */
  renames: ReadonlyArray<{ from: string; to: string }>
): Promise<void> {
  const { tableName } = collection;
  const stopped = fieldsStoppingUnique(oldFields, newFields, renames);
  if (stopped.length === 0) return;
  const db = adapter.getDrizzle();
  const dialect = adapter.dialect;
  // A column the table still keeps unique for its own reasons is left as it is: the system
  // `slug` column is unique whatever a field of that name says.
  const stillUnique = new Set(
    (desiredCollectionTable(collection, dialect).indexes ?? [])
      .filter(index => index.unique && index.columns.length === 1)
      .map(index => index.columns[0])
  );
  const unique = await readUniqueColumns(db, dialect, tableName);
  for (const field of stopped) {
    const column = toSnakeCase(field.name);
    if (stillUnique.has(column)) continue;
    const name = unique.get(column);
    // No name: the primary key, or SQLite's index for an inline UNIQUE, which no statement drops.
    if (name === undefined || name === null) continue;
    if (dialect === "postgresql") {
      await runStatement(
        db,
        dialect,
        sql`ALTER TABLE ${sql.identifier(tableName)} DROP CONSTRAINT IF EXISTS ${sql.identifier(name)}`
      );
      await runStatement(
        db,
        dialect,
        sql`DROP INDEX IF EXISTS ${sql.identifier(name)}`
      );
    } else if (dialect === "mysql") {
      await runStatement(
        db,
        dialect,
        sql`DROP INDEX ${sql.identifier(name)} ON ${sql.identifier(tableName)}`
      );
    } else {
      await runStatement(
        db,
        dialect,
        sql`DROP INDEX IF EXISTS ${sql.identifier(name)}`
      );
    }
  }
}
