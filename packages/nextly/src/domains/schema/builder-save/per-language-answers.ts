/**
 * The person's answer for a field kept per language that a save makes required: fill, or delete,
 * the entries that hold no value for it in the default language.
 *
 * A field kept per language (every translatable field under per-language storage, and a translated
 * entity's on the earlier layout) has no column on the main table: its values are in the entity's
 * translations table, one row per entry and language. Making it required writes no NOT NULL there,
 * since a language other than the default one may hold no value and fall back, so the schema
 * pipeline's questions, asked of the main table's columns, never reach it, and the dialog never
 * asks. A save that brings the answer itself (an API client, a Single's stated default) is settled
 * on the translations table's default-language rows (`resolutionStatements`), by every road a save
 * takes: its migration file, and the push that applies the change in development.
 *
 * @module domains/schema/builder-save/per-language-answers
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { NextlyError } from "../../../errors/nextly-error";
import type { FieldDefinition } from "../../../schemas/dynamic-collections";
import type { DatabaseInstance } from "../../../types/database-operations";
import { statedMoment } from "../../dynamic-collections/services/stated-default";
import { appLocalization } from "../../i18n/configured-locales";
import {
  countEntriesWithoutDefaultLanguageValue,
  countRowsBreakingNotNull,
} from "../pipeline/classifier/count-helpers";
import { liveColumnNames } from "../pipeline/diff/introspect-live";
import { deleteThresholdReached } from "../pipeline/pre-cleanup/executor";
import type {
  BrowserRenameResolution,
  LegacyResolutionsBundle,
} from "../pipeline/prompt-dispatcher/browser";
import { parseEventId, type Resolution } from "../pipeline/resolution/types";
import {
  resolutionStatements,
  type ColumnResolution,
  type PerLanguageColumn,
} from "../pipeline/sql-templates/resolution-statements";
import { applyMigrationWhole } from "../services/apply-migration-statements";
import {
  classifyFieldKind,
  fieldsStoredOnRow,
  toSnakeCase,
} from "../services/field-column-descriptor";
import { perLanguageAfter } from "../value-conversion/type-change/field-type-changes";

import { renamedFieldsOf } from "./schema-change-save";

/** A field as these answers read it: by its name, and whether it is required. */
type NamedField = { readonly name?: string; readonly required?: boolean };

/** A column's rename, as the save's renames name it (`CollectionSave.renamedFields`). */
interface FieldRename {
  from: string;
  to: string;
}

/**
 * The fields of an entity kept per language after a change, by name: its translatable fields
 * wherever the entity stores them per language (`perLanguageAfter`, the rule the save's type-change
 * check reads), none where it does not.
 */
export function keptPerLanguage(
  localized: boolean | undefined,
  fields: readonly unknown[]
): ReadonlySet<string> {
  return (
    perLanguageAfter(
      { localized: localized === true },
      fields as FieldDefinition[]
    ).translatedAfter ?? new Set()
  );
}

/**
 * Whether field `name` is required after a change and was not before it: an answer for its
 * entries is one the change asks. Before it, the field is found under the name the change renamed
 * it from (`renames`, by column), so a required field only renamed asks nothing; a field the change
 * adds is not there before it, nor in a list that is absent. Both lists are read as a row stores
 * them, a group with no name laying its fields out beside the others.
 */
export function madeRequired(
  before: unknown,
  after: unknown,
  name: string,
  renames: readonly FieldRename[] | undefined
): boolean {
  const named = (fields: unknown) =>
    Array.isArray(fields) ? fieldsStoredOnRow(fields as NamedField[]) : [];
  const required = (field: NamedField | undefined) => field?.required === true;
  const from = sourceColumn(renames, toSnakeCase(name));
  const now = named(after).find(f => f.name === name);
  const was = named(before).find(
    f => f.name !== undefined && toSnakeCase(f.name) === from
  );
  return required(now) && !required(was);
}

/**
 * The language whose value a required field kept per language needs: the site's default language,
 * as the running app reads it (Settings' where the configuration declares none), else
 * `configured`, the configuration's.
 */
export function defaultLanguage(configured: string | undefined): string {
  return appLocalization()?.defaultLocale ?? configured ?? "en";
}

/** Where a field kept per language on main table `table` settles its rows, in `locale`. */
export function perLanguageColumn(
  table: string,
  locale: string
): PerLanguageColumn {
  return { companionTable: `${table}_locales`, locale };
}

/**
 * A fill for a field of `type` as a statement writes it: a date as the moment it names, which the
 * statement stores in the dialect's form (`storedDateValue`), and any other value as it is. A
 * field kept per language is filled through this on both roads, the person's answer and a Single's
 * row fill alike, so the save's file and the push store the same value.
 */
export function fillValueOf(type: string | undefined, value: unknown): unknown {
  return type === "date" ? (statedMoment(value) ?? value) : value;
}

/**
 * The column a column was before a change's renames: the one renamed onto it, where a rename took
 * it, and itself otherwise. Read where the database still holds the column under its old name.
 */
export function sourceColumn(
  renames: readonly FieldRename[] | undefined,
  column: string
): string {
  return renames?.find(rename => rename.to === column)?.from ?? column;
}

/** The database an answer's rows are counted and settled in. */
interface AnswerDatabase {
  db: DatabaseInstance;
  dialect: SupportedDialect;
}

/**
 * How many entries of `table` an answer for a field kept per language settles, counted before the
 * change it comes with has run, so on the tables as they were: `source` is the field's column under
 * the name the database still has (`sourceColumn`).
 *
 * - Where the translations table has the column, the entries with no value in the default language.
 * - Where the main table has it, the field moves into the translations table with this change, its
 *   values copied over before the answer runs: the entries whose main column is empty.
 * - Where neither has it, the change adds the field, and no entry holds a value: every entry.
 *
 * None where the main table does not exist yet.
 */
export async function entriesToSettleBeforeChange(
  { db, dialect }: AnswerDatabase,
  target: { table: string; perLanguage: PerLanguageColumn; source: string }
): Promise<number> {
  const { table, perLanguage, source } = target;
  const { companionTable, locale } = perLanguage;
  const live = await liveColumnNames(db, dialect, [table, companionTable]);
  const columnsOf = (name: string) => live.get(name.toLowerCase());
  if (columnsOf(table) === undefined) return 0;
  const translated = columnsOf(companionTable)?.has(source) === true;
  if (!translated && columnsOf(table)?.has(source)) {
    return (
      await countRowsBreakingNotNull(db, dialect, { table, column: source })
    ).total;
  }
  return countEntriesWithoutDefaultLanguageValue(db, dialect, {
    table,
    companionTable,
    column: translated ? source : null,
    locale,
  });
}

/**
 * Refuses a delete answer for field `field` whose `rows` rows reach the delete threshold, saying
 * what it would delete and what to do instead. `locale` is the language whose value the rows lack,
 * for a field kept per language. `applied` says the change the answer comes with has run already
 * (`settleKeptPerLanguage`'s last count); without it nothing has.
 *
 * @throws NextlyError `NEXTLY_MIGRATION_APPLY_FAILED`, as any push refused is
 */
export function refuseDeleteAtThreshold(
  rows: number,
  answer: { field: string; locale?: string; applied?: boolean }
): void {
  const threshold = deleteThresholdReached(rows);
  if (threshold === undefined) return;
  const { field, locale, applied = false } = answer;
  const language =
    locale === undefined ? "" : ` in the default language ("${locale}")`;
  const without = `${rows} ${rows === 1 ? "row" : "rows"} with no value for "${field}"${language}`;
  const limit = `deleting ${threshold} or more at once is not allowed.`;
  throw new NextlyError({
    code: "NEXTLY_MIGRATION_APPLY_FAILED",
    publicMessage:
      (applied
        ? `No row was deleted: there are now ${without}, and ${limit} The rest of this change was applied. `
        : `Nothing was changed. This save would delete ${without}, and ${limit} `) +
      "Give those rows a value first, or fill them with one instead of deleting them, then save again.",
    logContext: {
      reason: "delete-threshold-reached",
      rows,
      threshold,
      ...answer,
    },
  });
}

/** The answers a push takes for a change, in the shapes it takes them, any of them absent. */
export interface PushAnswers {
  /** The entity's main table, which a typed answer's event names. */
  tableName: string;
  /** Whether the entity is translated after the change. */
  localized: boolean | undefined;
  /** The fields before the change, as the registry records them. */
  oldFields: unknown;
  newFields: readonly FieldDefinition[];
  /** The typed answers, each naming the column it settles by its event, as the dialog names one. */
  eventResolutions: readonly Resolution[] | undefined;
  /** The earlier per-field answers. */
  legacy: LegacyResolutionsBundle | undefined;
  /** The fills an update sends for the fields it adds. */
  fills: ReadonlyArray<{ field: string; value: unknown }> | undefined;
  /** A Single's row fills, by field (`dialogRowAnswers`). */
  rowFills: ReadonlyArray<{ field: string; value: unknown }> | undefined;
  /** The change's renames, as the dialog answers them. */
  renameResolutions: readonly BrowserRenameResolution[] | undefined;
}

/** An answer as the rows it settles, and the field it settles them for. */
interface FieldSettlement {
  field: string;
  perLanguage: PerLanguageColumn;
  resolution: ColumnResolution;
}

/**
 * The person's answers a push settles on fields kept per language, in `locale`: for each
 * field kept per language after it that it makes required (`madeRequired`), the answer given for
 * that field, settled on its default-language rows in `locale` (`resolutionStatements`). The first
 * answer given wins: a typed one, then an earlier per-field fill, then an update's fill. A field
 * without an answer keeps its entries as they are, as the dialog, which asks nothing for it,
 * leaves them; an answer for any other field is not this step's. None where the entity keeps no
 * value per language (`keptPerLanguage`).
 *
 * A Single's row fills (its document given the default each field new to its table states,
 * whether or not the field is required) are settled the same way, for a field kept per language
 * that no answer settles: its default-language row takes the default.
 */
function perLanguageSettlements(
  args: PushAnswers,
  locale: string
): FieldSettlement[] {
  const kept = keptPerLanguage(args.localized, args.newFields);
  const renames = renamedFieldsOf(args.renameResolutions ?? []);
  return fieldsStoredOnRow(args.newFields).flatMap(
    (field): FieldSettlement[] => {
      const name = field.name;
      if (typeof name !== "string" || !kept.has(name)) return [];
      const answer =
        (madeRequired(args.oldFields, args.newFields, name, renames)
          ? answerFor(args, name)
          : undefined) ?? fillFor(args.rowFills, name);
      if (answer === undefined) return [];
      return [settlement(args.tableName, field, answer, locale)];
    }
  );
}

/**
 * Refuses a push whose delete answer, for a field kept per language, would delete as many entries
 * as the threshold or more (`refuseDeleteAtThreshold`), before its first statement: what the
 * collection's push, a Single's push and a field group's push ask first, as the main table's apply
 * counts its own deletes before it runs any (`assertLiveCounts`). The save counted them while it
 * prepared, and an entry written since is counted here. Nothing has run yet, so the entries are
 * counted on the tables as the change finds them (`entriesToSettleBeforeChange`).
 */
export async function refusePerLanguageDeletes(
  database: AnswerDatabase,
  args: PushAnswers
): Promise<void> {
  const renames = renamedFieldsOf(args.renameResolutions ?? []);
  for (const each of perLanguageSettlements(args, defaultLanguage(undefined))) {
    if (each.resolution.kind !== "delete_nonconforming") continue;
    const { field, perLanguage } = each;
    refuseDeleteAtThreshold(
      await entriesToSettleBeforeChange(database, {
        table: args.tableName,
        perLanguage,
        source: sourceColumn(renames, each.resolution.columnName),
      }),
      { field, locale: perLanguage.locale }
    );
  }
}

/**
 * The push's settle of its answers for fields kept per language (`perLanguageSettlements`),
 * run as one change (`applyMigrationWhole`) where there is any, once the push has brought the
 * translations table in step: what the collection's push, a Single's push and a field group's push
 * run last.
 *
 * A delete's entries are counted once more just before its statements. The push has refused a
 * delete at the threshold before it changed anything (`refusePerLanguageDeletes`), so only entries
 * written without a value while the push ran can reach it here. The push has been applied by then:
 * the refusal leaves it applied, deletes nothing and says both, since an entry deleted cannot be
 * brought back and a save can be made again.
 */
export async function settleKeptPerLanguage(
  target: AnswerDatabase & {
    entity: "collection" | "single" | "field group";
  },
  args: PushAnswers
): Promise<void> {
  const settlements = perLanguageSettlements(args, defaultLanguage(undefined));
  for (const { field, perLanguage, resolution } of settlements) {
    if (resolution.kind !== "delete_nonconforming") continue;
    refuseDeleteAtThreshold(
      // The entries the delete takes, by the rule its statements read (`resolutionStatements`).
      await countEntriesWithoutDefaultLanguageValue(target.db, target.dialect, {
        table: resolution.tableName,
        companionTable: perLanguage.companionTable,
        column: resolution.columnName,
        locale: perLanguage.locale,
      }),
      { field, locale: perLanguage.locale, applied: true }
    );
  }
  const statements = settlements.flatMap(({ resolution }) =>
    resolutionStatements(resolution, target.dialect)
  );
  if (statements.length === 0) return;
  await applyMigrationWhole({
    db: target.db,
    dialect: target.dialect,
    migrationSQL: statements.join("\n--> statement-breakpoint\n"),
    entity: target.entity,
  });
}

/** The settlement of `answer` for `field`, kept per language on main table `table`. */
function settlement(
  table: string,
  field: FieldDefinition,
  answer: Answer,
  locale: string
): FieldSettlement {
  const perLanguage = perLanguageColumn(table, locale);
  const settled = {
    tableName: table,
    columnName: toSnakeCase(field.name),
    perLanguage,
  };
  const settling = (resolution: ColumnResolution): FieldSettlement => ({
    field: field.name,
    perLanguage,
    resolution,
  });
  if (answer.kind === "delete") {
    return settling({ ...settled, kind: "delete_nonconforming" });
  }
  const json = classifyFieldKind(field, "collection") === "json";
  return settling({
    ...settled,
    kind: "fill",
    value: fillValueOf(field.type, answer.value),
    ...(json ? { json: true } : {}),
  });
}

/** An answer for a field's entries: fill them, or delete them. */
type Answer = { kind: "fill"; value: unknown } | { kind: "delete" };

/** A fill for field `name` among `fills`, as the answer it is. */
function fillFor(
  fills: ReadonlyArray<{ field: string; value: unknown }> | undefined,
  name: string
): Answer | undefined {
  const fill = fills?.find(f => f.field === name);
  return fill === undefined ? undefined : { kind: "fill", value: fill.value };
}

/** The answer given for field `name` in any of the push's shapes, the first of them. */
function answerFor(args: PushAnswers, name: string): Answer | undefined {
  return (
    typedAnswerFor(args.eventResolutions ?? [], args.tableName, name) ??
    earlierFillFor(args.legacy, name) ??
    fillFor(args.fills, name)
  );
}

/** The typed answer naming field `name`'s column on `table` by its event. */
function typedAnswerFor(
  resolutions: readonly Resolution[],
  table: string,
  name: string
): Answer | undefined {
  const column = toSnakeCase(name);
  for (const resolution of resolutions) {
    if (resolution.kind === "provide_default") {
      if (namesColumn(resolution.eventId, table, column)) {
        return { kind: "fill", value: resolution.value };
      }
    } else if (resolution.kind === "delete_nonconforming") {
      if (namesColumn(resolution.eventId, table, column)) {
        return { kind: "delete" };
      }
    }
  }
  return undefined;
}

/** Whether `eventId` names `column` of `table`; a malformed one names none, as the push reads it. */
function namesColumn(eventId: string, table: string, column: string): boolean {
  try {
    const event = parseEventId(eventId);
    return event.table === table && event.column === column;
  } catch {
    return false;
  }
}

/** An earlier per-field fill for field `name`, read as an own property only. */
function earlierFillFor(
  legacy: LegacyResolutionsBundle | undefined,
  name: string
): Answer | undefined {
  const byFieldName = legacy?.byFieldName ?? {};
  // Never a member every object inherits (`constructor`).
  if (!Object.hasOwn(byFieldName, name)) return undefined;
  const earlier = byFieldName[name];
  return earlier?.action === "provide_default"
    ? { kind: "fill", value: earlier.value }
    : undefined;
}
