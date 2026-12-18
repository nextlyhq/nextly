/**
 * Before a schema change makes a translated field shared, refuse what cannot move and archive what
 * will.
 *
 * A field that stops being translated keeps its other languages' values only because they are
 * written to `nextly_i18n_archive` before its companion column is dropped. That write happens here,
 * before the change alters anything: no main-table ALTER, no registry write, no companion DDL. An
 * archive that refuses the real values (a missing table, a drifted column) therefore stops the
 * change while nothing has moved, and the refusal says so.
 *
 * @module domains/i18n/migration/archive-preflight
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { isVirtualField } from "../../../collections/fields/virtual";
import { NextlyError } from "../../../errors/nextly-error";
import type { FieldDefinition } from "../../../schemas/dynamic-collections";
import type { ColumnSpec } from "../../schema/pipeline/diff/types";
import {
  readIndexUniqueness,
  uniqueIndexNames,
} from "../../schema/pipeline/live-table-facts";
import {
  type ColumnOrigin,
  fieldsStoredOnRow,
} from "../../schema/services/field-column-descriptor";
import { isFieldLocalized } from "../classify-fields";
import {
  companionColumnNames,
  liveCompanionColumns,
  localizedColumnsOnMain,
} from "../runtime/companion-io";
import { fieldsTurningTranslatedInside } from "../shared-structure";

import { companionColumnsThatCannotHold } from "./companion-column-holds";
import {
  isUniqueField,
  type UniqueTranslatedColumn,
} from "./companion-unique-indexes";
import { ddlType } from "./ddl-types";
import { fieldTurningTranslatedRefusal } from "./disable-keeping-overlays";
import { ensureI18nArchive } from "./ensure-archive";
import { fieldsJoiningTranslation } from "./field-joins-translation";
import {
  type LeavingFieldLike,
  refusalsForFieldsJoiningTranslation,
  refusalsForFieldsLeavingTranslation,
  refusalsForMovedJoinsNarrowed,
  refusalsForTranslatedFieldRenamedAndReshaped,
  refusalsForTranslatedFieldRenamedAsTranslationEnds,
  refusalsForTranslatedFieldsRemovedBesideAdded,
  moveKeepsEveryValue,
  storageDiffers,
  type TranslationSurface,
  withoutLeavingConstraints,
} from "./field-leaves-translation-rules";
import { fieldToLocalizedColumnSpec } from "./field-to-column-spec";
import { copyLiveness } from "./generate-down";
import { refusalsForConstrainedFieldsLeaving } from "./leaving-constraint-preconditions";
import {
  lossesOnMove,
  mergeLosses,
  nonConstantSqliteDefaults,
  refusalsForMovesLosingDefinition,
} from "./move-keeps-definition";
import {
  buildLeavingFieldsArchiveStatements,
  disableDroppingOverlays,
  type FieldRename,
  fieldsLeavingTranslation,
  overlaysLeftBehind,
} from "./reconcile-companion";
import type { I18nTransitionKind } from "./transition-state";
import {
  duplicateTranslatedValues,
  duplicateValuesSeededFromMain,
  refusalsForTranslatedUniqueOverDuplicates,
  refuseUnindexableTranslatedUnique,
  type TranslatedDuplicate,
} from "./translated-unique-preconditions";

/**
 * Creates the archive table when it is missing, then runs the given archive writes.
 *
 * @throws NextlyError `NEXTLY_MIGRATION_APPLY_FAILED` when the table cannot be created or a write
 *   is refused, before anything else has changed
 */
async function writeArchiveFirst(
  adapter: DrizzleAdapter,
  entity: string,
  writes: readonly string[]
): Promise<void> {
  const dialect = adapter.getCapabilities().dialect;
  try {
    await ensureI18nArchive(adapter, dialect);
    for (const statement of writes) {
      await adapter.executeQuery(statement);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new NextlyError({
      code: "NEXTLY_MIGRATION_APPLY_FAILED",
      publicMessage:
        "The localization archive could not be written, so nothing was changed. " +
        "A field that stops being translated keeps its other languages' values there.",
      logMessage: `localization archive not writable: ${reason}`,
      logContext: { entity },
      cause: error instanceof Error ? error : undefined,
    });
  }
}

/**
 * `args` with the fields a row holds: a group with no name is layout only, and the fields it holds
 * are stored on the row as the entity's own, so a check walks them as it walks a top-level field.
 */
function onRow<
  A extends {
    oldFields: readonly LeavingFieldLike[];
    newFields: readonly LeavingFieldLike[];
  },
>(given: A): A {
  return {
    ...given,
    oldFields: fieldsStoredOnRow(given.oldFields),
    newFields: fieldsStoredOnRow(given.newFields),
  };
}

/**
 * The first step of every schema change that can make a translated field shared, taken before the
 * change alters anything. It is one call so the collection save, the collection, Single and
 * field-group schema dialogs and the Single save cannot answer it differently.
 *
 * What cannot leave translation in one change is refused first
 * (`refusalsForFieldsLeavingTranslation`, the rule `migrate:create` applies too):
 * - A field whose storage changes in the same edit: its type (text becoming a number) or its
 *   bounds (a shorter maximum length, a smaller precision). Its values are copied into the shared
 *   column as they are, without the conversion and confirmation such a change goes through on its
 *   own, so one the new column cannot hold would fail part-way, be truncated, or be kept against
 *   the field's new rules.
 * - A Required or Unique field whose default-language values cannot take the setting once they
 *   are shared (`refusalsForConstrainedFieldsLeaving`): an entry with none, for Required; two
 *   entries that would share one, for Unique. Each surface creates the shared column without the
 *   setting and applies it after the copy, so values that can take it leave in one change.
 *
 * A shared field that becomes translated while its storage changes is refused here too
 * (`refusalsForFieldsJoiningTranslation`): its value would be copied as it is into a companion
 * column of the new shape.
 *
 * Then every non-default language's value of each leaving field is written to the archive. The
 * writes are safe to repeat, so the companion transition that later drops the column, and a
 * migration file replayed elsewhere, can make them again without adding rows. Should a later step
 * of the change be refused, the rows written here are copies of values that are still in place.
 * A leaving field whose values an earlier apply of the change already moved onto the main table,
 * dropping its companion column, is neither judged nor archived again (`movedLeavingFields`), so
 * the same change, retried, can finish.
 *
 * Nothing is asked when no field leaves translation, or when the entity is not translated before
 * and after the change (turning translation off for the whole entity archives by its own path).
 * Turning translation off or on still refuses a field that is or becomes translated removed beside
 * an added one, as neither move can follow it to its new name.
 *
 * @throws NextlyError `VALIDATION_ERROR` naming each reshaped field and the order that works,
 *   leaving or joining, and each constrained field with how many entries are in the way; or
 *   `NEXTLY_MIGRATION_APPLY_FAILED` when the archive refuses the values
 */
export async function archiveFieldsLeavingTranslation(given: {
  adapter: DrizzleAdapter;
  /** The collection, Single or field group being changed. */
  entity: string;
  /** Which of the three it is, recorded with its archive rows. */
  kind: I18nTransitionKind;
  /** Its main table; the companion is `<tableName>_locales`. */
  tableName: string;
  /** Which builder made the entity's table, which decides a column's bounds. */
  builtBy: ColumnOrigin;
  /** The language whose value becomes the shared one where it is live, and is not archived. */
  defaultLocale: string;
  /**
   * The site's languages in its order. With each row's own publish state, it decides the language
   * an entry's shared value is taken from when the default language's is not what readers saw
   * (`copyLiveness`); omitted, the default language's, else the first by code.
   */
  languageOrder?: readonly string[];
  oldFields: readonly LeavingFieldLike[];
  newFields: readonly LeavingFieldLike[];
  wasLocalized: boolean;
  isLocalized: boolean;
  /**
   * The rename the schema dialog's answer decided (`resolveCompanionRename`): a field renamed,
   * or `null` when the admin chose to drop and add. Left out by a save with no dialog, which
   * decides by the main table's rule (`detectFieldRename`) instead.
   */
  renamed?: FieldRename | null;
  /**
   * With `renamed: null` from a request's answers rather than the dialog's: the one translated
   * field the request answered `drop_and_add` for. Its removal is the request's choice, so the
   * removed-beside-added refusal leaves it out and still asks about every other translated field
   * the change removes. Left out with the dialog's `null`, which answers for the whole change.
   */
  droppedByAnswer?: string;
  /**
   * Set by the schema dialogs, whose push refuses a main-table column drop the admin did not
   * confirm (`BrowserPromptDispatcher`). Before translation is on, every field is a main-table
   * column, so that refusal already asks about each one the change takes away.
   */
  mainDropsConfirmed?: boolean;
  /**
   * Set to judge the change and write nothing: every refusal below is asked, and the archive is
   * not written. A save that asks other questions between its judgements and its first write (a
   * schema dialog's, `refuseUnansweredDialogQuestions`) judges first this way, and archives after.
   */
  judgeOnly?: boolean;
}): Promise<void> {
  const args = onRow(given);
  // The companion's columns, read at most once whichever check below asks first.
  let companionRead: Promise<readonly ColumnSpec[]> | undefined;
  const companionColumns = () =>
    (companionRead ??= liveCompanionColumns(args.adapter, args.tableName));
  // A translated field renamed in this change: judged under its new name, as the companion
  // transition will move it.
  const rename =
    args.wasLocalized && args.isLocalized
      ? await renameInChange(args)
      : undefined;
  // Turning translation on or off moves each translated field's values into a new column, which
  // must not lose part of the definition the column they leave has.
  await refuseTranslationMovesLosingDefinition({ ...args, surface: "builder" });
  // First, because the checks after it query a translated field's companion column as the field
  // defines it, and over a column that cannot hold that the database refuses the query outright.
  await refuseCompanionColumnsThatCannotHold(args, rename, companionColumns);
  await refuseTranslatedUniqueThatCannotHold(args);
  if (!args.wasLocalized) {
    // Turning translation on moves a field's main column to the companion only under a name the
    // field has before and after the change (`buildCompanionTransitionStatements`), so one that
    // becomes translated and is removed beside an added field, a rename included, would lose its
    // value with its main column. A rename is not carried by that move, so only an explicit
    // drop-and-add answer passes, or a save whose main-table drops are confirmed on their own.
    if (args.isLocalized && !args.mainDropsConfirmed) {
      refuseTranslatedFieldsRemovedBesideAdded(args, args.oldFields, {
        translationStarts: true,
      });
    }
    return;
  }
  if (!args.isLocalized) {
    // A repeater's or group's text kept per language has no way home onto its structure, so
    // turning translation off is refused before anything changes, naming each one the companion
    // holds an overlay for (`disableDroppingOverlays`), as a migration file's refusal names them.
    const overlays = disableDroppingOverlays({
      slug: args.entity,
      kind: args.kind,
      oldFields: args.oldFields,
      dialect: args.adapter.dialect,
      builtBy: args.builtBy,
      liveCompanionColumns: (await companionColumns()).map(c => c.name),
    });
    if (overlays) throw overlays;
    await refuseRenameAsTranslationEnds(args);
    // Turning translation off restores each field from the companion under the name it had, so
    // a translated field removed beside an added one is restored under a name no field has.
    refuseTranslatedFieldsRemovedBesideAdded(args, args.oldFields);
    return;
  }
  // Renamed and made shared, a field leaves translation, and its archive, its refusals and its
  // settings are asked for here, before the main table changes.
  const oldFields = rename
    ? args.oldFields.map(f =>
        f === rename.from ? { ...f, name: rename.to.name } : f
      )
    : args.oldFields;
  const leaving = new Set(fieldsLeavingTranslation(oldFields, args.newFields));
  const joining = fieldsJoiningTranslation(oldFields, args.newFields);
  // Before the early return below: a change that only removes and adds translated fields changes
  // no field's translation, and is exactly the one that would drop a column unasked.
  refuseTranslatedFieldsRemovedBesideAdded(args, oldFields);
  // A repeater or group left keeping no text inside would have its overlay dropped, with every
  // language's text in it (`overlaysLeftBehind`): refused before anything changes. Its fields
  // changing translation is no field leaving translation, so this too goes before the early return.
  const leftBehind = overlaysLeftBehind({
    slug: args.entity,
    kind: args.kind,
    oldFields,
    newFields: args.newFields,
    dialect: args.adapter.dialect,
    builtBy: args.builtBy,
    liveCompanionColumns: (await companionColumns()).map(c => c.name),
  });
  if (leftBehind) throw leftBehind;
  // A shared field inside a container keeping its text per language made translated: its stored
  // value, every language's, would be taken by the first language saved
  // (`fieldsTurningTranslatedInside`). Refused before anything changes, translation staying on.
  if (args.wasLocalized && args.isLocalized) {
    const turning = fieldTurningTranslatedRefusal(
      { kind: args.kind, slug: args.entity },
      fieldsTurningTranslatedInside(oldFields, args.newFields)
    );
    if (turning) throw turning;
  }
  // Nothing to judge or archive when no field changes whether it is translated, or its name.
  if (leaving.size === 0 && joining.length === 0 && !rename) {
    return;
  }
  const dialect = args.adapter.getCapabilities().dialect;
  // The companion's columns as this database has them: they say where a renamed field's values
  // are, and which leaving fields an earlier apply already moved.
  const live = new Set((await companionColumns()).map(c => c.name));
  const renamedFrom = renamedSource(
    live,
    renamedColumn(rename, args.builtBy, dialect)
  );
  const moved = await movedLeavingFields(args.adapter, args.tableName, live, {
    leaving,
    oldFields,
    renamedFrom,
    builtBy: args.builtBy,
    dialect,
  });
  const joined = await movedJoiningFields(args.adapter, args.tableName, live, {
    joining,
    newFields: args.newFields,
    builtBy: args.builtBy,
    dialect,
  });

  const shapeRefusals = [
    ...refusalsForFieldsLeavingTranslation({
      leaving,
      newFields: args.newFields,
      oldFields,
      dialect,
      builtBy: args.builtBy,
      surface: "builder",
    }),
    ...refusalsForFieldsJoiningTranslation({
      // A field whose values an earlier apply already moved has nothing left to copy, so its
      // storage changing is judged apart, below.
      reshaped: joiningFieldsLosingValues(
        joining.filter(name => !joined.has(name)),
        { ...args, oldFields },
        dialect
      ),
      surface: "builder",
    }),
    ...refusalsForMovedJoinsNarrowed({
      narrowed: joiningFieldsLosingValues(
        [...joined],
        { ...args, oldFields },
        dialect
      ),
      surface: "builder",
    }),
    ...refusalsForTranslatedFieldRenamedAndReshaped({
      reshaped: rename && reshaped(rename, args.builtBy, dialect),
    }),
  ];
  // A Required or Unique field leaving translation takes its setting on once the default
  // language's values are shared, so those values are asked whether they can take it. A field
  // refused above for its storage is not asked as well.
  const refusedPaths = new Set(shapeRefusals.map(r => r.path));
  const refusals = [
    ...shapeRefusals,
    ...(await refusalsForConstrainedFieldsLeaving({
      adapter: args.adapter,
      dialect,
      tableName: args.tableName,
      builtBy: args.builtBy,
      defaultLocale: args.defaultLocale,
      liveness: copyLiveness(args.languageOrder, live.has("_status")),
      // A field whose values an earlier apply already moved has none left here to ask.
      leaving: new Set(
        [...leaving].filter(
          name => !refusedPaths.has(`fields.${name}`) && !moved.has(name)
        )
      ),
      oldFields,
      newFields: args.newFields,
      renamedFrom,
      surface: "builder",
    })),
  ];
  if (refusals.length > 0) {
    throw NextlyError.validation({
      errors: refusals,
      logContext: {
        entity: args.entity,
        fields: refusals.map(r => r.path),
      },
    });
  }
  if (leaving.size === 0 || args.judgeOnly === true) return;

  await writeArchiveFirst(
    args.adapter,
    args.entity,
    buildLeavingFieldsArchiveStatements({
      slug: args.entity,
      kind: args.kind,
      tableName: args.tableName,
      dialect,
      builtBy: args.builtBy,
      defaultLocale: args.defaultLocale,
      languageOrder: args.languageOrder,
      companionHasStatus: live.has("_status"),
      // A moved field's archive rows were written by the apply that moved it.
      oldFields: oldFields.filter(f => !moved.has(f.name)),
      newFields: args.newFields,
      renamedFrom,
    })
  );
}

/**
 * Refuses a field this change makes translated (added as translated, joining translation, or
 * translated as the entity's translation starts) whose companion column is already there and
 * cannot hold every value the field allows (`companionColumnsThatCannotHold`), before anything
 * changes.
 */
async function refuseCompanionColumnsThatCannotHold(
  args: Pick<
    Parameters<typeof archiveFieldsLeavingTranslation>[0],
    | "adapter"
    | "entity"
    | "tableName"
    | "builtBy"
    | "oldFields"
    | "newFields"
    | "wasLocalized"
    | "isLocalized"
  >,
  rename: TranslatedFieldRename | undefined,
  companionColumns: () => Promise<readonly ColumnSpec[]>
): Promise<void> {
  if (!args.isLocalized) return;
  // Translated before the change: none when translation starts with it, and a field the change
  // renames under its new name.
  const translatedBefore = new Set(
    args.wasLocalized
      ? args.oldFields
          .filter(f => isFieldLocalized(f, true))
          .map(f => (f === rename?.from ? rename.to.name : f.name))
      : []
  );
  const becomingTranslated = args.newFields.filter(
    f => isFieldLocalized(f, true) && !translatedBefore.has(f.name)
  );
  if (becomingTranslated.length === 0) return;
  const live = await companionColumns();
  // No companion yet, or none of its columns: nothing is there to take.
  if (live.length === 0) return;
  const cannotHold = companionColumnsThatCannotHold({
    fields: becomingTranslated,
    live,
    dialect: args.adapter.getCapabilities().dialect,
    builtBy: args.builtBy,
    surface: "builder",
  });
  if (cannotHold.length > 0) {
    throw NextlyError.validation({
      errors: cannotHold.map(c => c.refusal),
      logContext: {
        entity: args.entity,
        companionTable: `${args.tableName}_locales`,
        columns: cannotHold.map(c => c.columns),
      },
    });
  }
}

/**
 * Refuses a translated field becoming unique within each language where the rule cannot hold,
 * before anything runs: on a server that cannot key the index (`refuseUnindexableTranslatedUnique`),
 * or where a language already holds a value twice (`refusalsForTranslatedUniqueOverDuplicates`),
 * naming the documents. A field that was already unique and translated was checked when it became
 * so, and a column the companion does not have yet holds nothing to collide.
 *
 * @throws NextlyError `VALIDATION_ERROR` naming each field the rule cannot hold for
 */
export async function refuseTranslatedUniqueThatCannotHold(
  given: Pick<
    Parameters<typeof archiveFieldsLeavingTranslation>[0],
    | "adapter"
    | "entity"
    | "tableName"
    | "builtBy"
    | "oldFields"
    | "newFields"
    | "wasLocalized"
    | "isLocalized"
  > &
    Partial<
      Pick<
        Parameters<typeof archiveFieldsLeavingTranslation>[0],
        "defaultLocale" | "renamed"
      >
    >
): Promise<void> {
  const args = onRow(given);
  const companionTable = `${args.tableName}_locales`;
  // Judged against the indexes the companion has, so a field marked unique before the rule was
  // enforced, and never indexed, is checked as the save that indexes it. Only read when a field
  // is unique, so most saves ask nothing.
  const indexedOn =
    args.wasLocalized && args.isLocalized && args.newFields.some(isUniqueField)
      ? {
          companionTable,
          // Only the unique ones: an index under the name that is not unique holds nothing, so
          // the save that replaces it asks the duplicates first, as it would of a missing one.
          names: uniqueIndexNames(
            await readIndexUniqueness(
              args.adapter.getDrizzle(),
              args.adapter.getCapabilities().dialect,
              companionTable
            )
          ),
        }
      : undefined;
  const becoming = refuseUnindexableTranslatedUnique(args.adapter, {
    ...args,
    indexedOn,
  });
  if (becoming.length === 0 || !args.isLocalized) return;
  // Where the values the new index must hold are RIGHT NOW, which is not always the column the
  // field will end up in, so each field is judged where its values are:
  // - a field that is translated already: on the companion, under the column the field has now,
  //   which for a field this change renames is still its old one;
  // - a field joining translation in this change, whether the entity's translation starts now or
  //   the entity was translated already: on the main table, and the move copies every row into
  //   the default language before creating the index, so main's duplicates become that
  //   language's. Checked here because the main-table uniqueness preflight leaves out a field
  //   that is becoming translated, so otherwise nobody looks at these values and the index fails
  //   after the create, the seed and the column drops — on MySQL, already committed.
  const onMain = await columnsStillOnMain(args, becoming);
  const joining = new Set(onMain.map(c => c.column));
  const duplicates = [
    ...(args.wasLocalized
      ? await duplicatesAlreadyOnCompanion(
          args,
          companionTable,
          becoming.filter(c => !joining.has(c.column))
        )
      : []),
    ...(await duplicateValuesSeededFromMain(
      args.adapter,
      { mainTable: args.tableName, locale: args.defaultLocale ?? "en" },
      onMain
    )),
  ];
  const refusals = refusalsForTranslatedUniqueOverDuplicates(duplicates);
  if (refusals.length === 0) return;
  throw NextlyError.validation({
    errors: refusals,
    logContext: { entity: args.entity, fields: refusals.map(r => r.path) },
  });
}

/**
 * The duplicates a companion already holds for the fields becoming unique, each read from the
 * column its values are in now.
 *
 * A field this change renames keeps its values in its OLD column until the rename runs, so the
 * new name finds nothing: asked under it, the check passed over existing duplicates, the rename
 * carried them across intact, and the index creation failed afterwards — on MySQL behind DDL
 * that had already committed. A column that is on neither name holds nothing to collide.
 */
async function duplicatesAlreadyOnCompanion(
  args: Pick<
    Parameters<typeof refuseTranslatedUniqueThatCannotHold>[0],
    "adapter" | "tableName" | "builtBy" | "oldFields" | "newFields" | "renamed"
  >,
  companionTable: string,
  becoming: readonly UniqueTranslatedColumn[]
): Promise<TranslatedDuplicate[]> {
  const live = new Set(
    await companionColumnNames(args.adapter, args.tableName)
  );
  const renamedFrom = renamedColumn(
    await renameInChange(args),
    args.builtBy,
    args.adapter.getCapabilities().dialect
  );
  const sources = becoming.flatMap(column => {
    if (live.has(column.column)) return [column];
    const from = renamedFrom?.get(column.column);
    // Named by the field the save asks for, so the refusal reads under the name being saved.
    return from !== undefined && live.has(from)
      ? [{ ...column, column: from }]
      : [];
  });
  return duplicateTranslatedValues(args.adapter, companionTable, sources);
}

/** Those of `becoming` whose values the main table still holds, and an enable will copy over. */
async function columnsStillOnMain(
  args: Pick<
    Parameters<typeof refuseTranslatedUniqueThatCannotHold>[0],
    "adapter" | "tableName" | "newFields"
  >,
  becoming: readonly UniqueTranslatedColumn[]
): Promise<UniqueTranslatedColumn[]> {
  const present = new Set(
    (
      await localizedColumnsOnMain(args.adapter, args.tableName, args.newFields)
    ).map(c => c.name)
  );
  return becoming.filter(c => present.has(c.column));
}

/**
 * Refuses a change that removes translated fields while it adds others with no rename decided
 * for them (`refusalsForTranslatedFieldsRemovedBesideAdded`), before anything runs. An explicit
 * drop-and-add answer from the schema dialog is the admin choosing the drop, so it passes.
 *
 * @throws NextlyError `VALIDATION_ERROR` naming each removed field and the two saves that work
 */
function refuseTranslatedFieldsRemovedBesideAdded(
  args: Parameters<typeof archiveFieldsLeavingTranslation>[0],
  oldFields: readonly LeavingFieldLike[],
  /** Set for the change that turns translation on, whose refusal names that save first. */
  options: { translationStarts?: boolean } = {}
): void {
  if (args.renamed === null && args.droppedByAnswer === undefined) return;
  const before = new Set(oldFields.map(f => f.name));
  const after = new Set(args.newFields.map(f => f.name));
  // Any new field that stores something, translated or shared, wherever it stores it: a column
  // on the main table or the companion, a junction table, a field group's own table. A translated
  // field renamed to a type that is shared by default reads as one removed and one shared field
  // added. Only a virtual field stores nothing.
  const storesSomething = (
    f: LeavingFieldLike & { virtual?: unknown; options?: unknown }
  ) => !isVirtualField(f);
  const added = args.newFields
    .filter(f => !before.has(f.name) && storesSomething(f))
    .map(f => f.name);
  // A field the request answered drop_and_add for is removed by its own choice.
  const removed = oldFields.filter(
    f =>
      !after.has(f.name) &&
      isFieldLocalized(f, true) &&
      f.name !== args.droppedByAnswer
  );
  // Judged by name first, so a change that does not both remove and add asks the adapter nothing.
  if (added.length === 0 || removed.length === 0) return;
  const dialect = args.adapter.getCapabilities().dialect;
  const refusals = refusalsForTranslatedFieldsRemovedBesideAdded({
    removed: removed
      .filter(
        f => fieldToLocalizedColumnSpec(f, dialect, args.builtBy) !== null
      )
      .map(f => f.name),
    added,
    translationStarts: options.translationStarts,
  });
  if (refusals.length === 0) return;
  throw NextlyError.validation({
    errors: refusals,
    logContext: { entity: args.entity, fields: refusals.map(r => r.path) },
  });
}

/**
 * Refuses a translated field renamed in the change that turns translation off
 * (`refusalsForTranslatedFieldRenamedAsTranslationEnds`), before anything runs.
 *
 * @throws NextlyError `VALIDATION_ERROR` naming the field and the two saves that work
 */
async function refuseRenameAsTranslationEnds(
  args: Parameters<typeof archiveFieldsLeavingTranslation>[0]
): Promise<void> {
  if (!oneTranslatedFieldReplaced(args)) return;
  const rename = await translatedFieldRename(
    args,
    args.adapter.getCapabilities().dialect
  );
  const refusals = refusalsForTranslatedFieldRenamedAsTranslationEnds({
    renamed: rename?.to.name,
  });
  if (refusals.length === 0) return;
  throw NextlyError.validation({
    errors: refusals,
    logContext: { entity: args.entity, fields: refusals.map(r => r.path) },
  });
}

/**
 * Where the renamed field's values are read from (`renamed` maps its new column to its old one):
 * the old column while the companion `live` still has it; undefined once an earlier apply renamed
 * it, so they are read under the new name.
 */
function renamedSource(
  live: ReadonlySet<string>,
  renamed: ReadonlyMap<string, string> | undefined
): ReadonlyMap<string, string> | undefined {
  if (!renamed) return undefined;
  const [[, from]] = [...renamed];
  return live.has(from) ? renamed : undefined;
}

/** A retry of a change that made fields translated, as this preflight judges it. */
export interface JoinRetries {
  /** The joining fields whose values an earlier apply already moved (`movedJoiningFields`). */
  moved: ReadonlySet<string>;
  /** Those of `moved` whose storage the change narrows (`joiningFieldsLosingValues`). */
  narrowed: ReadonlySet<string>;
}

/**
 * The fields `newFields` makes translated whose values an earlier apply of that change already
 * moved into the translations table, and which of them the change narrows, read from the database
 * and judged as this preflight judges them. A writer that generates a migration before the push
 * runs this preflight hands them to the generator, so the file it writes is judged for a retry as
 * the push is. With no joining field the database is not read.
 */
export async function joinRetries(given: {
  adapter: DrizzleAdapter;
  /** The entity's main table; the companion is `<tableName>_locales`. */
  tableName: string;
  builtBy: ColumnOrigin;
  oldFields: readonly LeavingFieldLike[];
  newFields: readonly LeavingFieldLike[];
}): Promise<JoinRetries> {
  const args = onRow(given);
  const joining = fieldsJoiningTranslation(args.oldFields, args.newFields);
  if (joining.length === 0) return { moved: new Set(), narrowed: new Set() };
  const dialect = args.adapter.getCapabilities().dialect;
  const live = new Set(
    (await liveCompanionColumns(args.adapter, args.tableName)).map(c => c.name)
  );
  const moved = await movedJoiningFields(args.adapter, args.tableName, live, {
    joining,
    newFields: args.newFields,
    builtBy: args.builtBy,
    dialect,
  });
  return {
    moved,
    narrowed: new Set(joiningFieldsLosingValues([...moved], args, dialect)),
  };
}

/**
 * The joining fields whose values an earlier apply of the same change already moved, the mirror of
 * `movedLeavingFields`: the field's column is among the companion's `live` columns, AND the main
 * table no longer has its shared column. That apply copied the shared values into the companion
 * and dropped the main column, then stopped before the registry recorded it. A retry copies
 * nothing, so the rule against a field's storage changing as it joins, whose values would be copied
 * into a column of the new shape, has nothing to judge: the column holding them was judged able to
 * hold the field's values before anything else (`refuseCompanionColumnsThatCannotHold`). The main
 * table is read only when a joining field's column is on the companion.
 */
async function movedJoiningFields(
  adapter: DrizzleAdapter,
  tableName: string,
  live: ReadonlySet<string>,
  args: {
    joining: readonly string[];
    newFields: readonly LeavingFieldLike[];
    builtBy: ColumnOrigin;
    dialect: SupportedDialect;
  }
): Promise<Set<string>> {
  const columnOf = (f: LeavingFieldLike) =>
    fieldToLocalizedColumnSpec(f, args.dialect, args.builtBy)?.name;
  const onCompanion = args.newFields.filter(f => {
    const col = args.joining.includes(f.name) ? columnOf(f) : undefined;
    return col !== undefined && live.has(col);
  });
  if (onCompanion.length === 0) return new Set();
  const onMain = new Set(
    (await localizedColumnsOnMain(adapter, tableName, onCompanion)).map(
      c => c.name
    )
  );
  return new Set(
    onCompanion
      .filter(f => {
        const col = columnOf(f);
        return col !== undefined && !onMain.has(col);
      })
      .map(f => f.name)
  );
}

/**
 * The leaving fields whose values an earlier apply of the same change already moved: the column
 * they are read from (under its old name for a renamed field, `renamedFrom`) is not among the
 * companion's `live` columns, AND the main table has the field's shared column. That apply copied
 * their default language's values onto the main table, archived the other languages and dropped
 * the companion column, then stopped before the registry recorded it, for instance when the push
 * applying a Required or Unique setting was refused. A retry has no values of theirs left to judge
 * or archive.
 *
 * A companion column missing while the main table has no shared column either is not that state
 * (a companion that drifted, or was only partly provisioned), so such a field is judged and
 * archived as any other, and the read of its missing column refuses the change before any schema
 * work. The main table is read only when a companion column is missing.
 */
async function movedLeavingFields(
  adapter: DrizzleAdapter,
  tableName: string,
  live: ReadonlySet<string>,
  args: {
    leaving: ReadonlySet<string>;
    oldFields: readonly LeavingFieldLike[];
    renamedFrom: ReadonlyMap<string, string> | undefined;
    builtBy: ColumnOrigin;
    dialect: SupportedDialect;
  }
): Promise<Set<string>> {
  const columnOf = (f: LeavingFieldLike) =>
    fieldToLocalizedColumnSpec(f, args.dialect, args.builtBy)?.name;
  const offCompanion = args.oldFields.filter(f => {
    const col = args.leaving.has(f.name) ? columnOf(f) : undefined;
    return col !== undefined && !live.has(args.renamedFrom?.get(col) ?? col);
  });
  if (offCompanion.length === 0) return new Set();
  const onMain = new Set(
    (await localizedColumnsOnMain(adapter, tableName, offCompanion)).map(
      c => c.name
    )
  );
  return new Set(
    offCompanion
      .filter(f => {
        const col = columnOf(f);
        return col !== undefined && onMain.has(col);
      })
      .map(f => f.name)
  );
}

/**
 * The rename in this change: the one the dialog's answer decided, when the caller has one, else
 * the one the main table's rule finds for a translated field replaced by a new one.
 */
async function renameInChange(args: {
  adapter: DrizzleAdapter;
  oldFields: readonly LeavingFieldLike[];
  newFields: readonly LeavingFieldLike[];
  renamed?: FieldRename | null;
}): Promise<TranslatedFieldRename | undefined> {
  const decided = args.renamed;
  if (decided === null) return undefined;
  if (decided !== undefined) {
    const from = args.oldFields.find(f => f.name === decided.from);
    const to = args.newFields.find(f => f.name === decided.to);
    return from && to ? { from, to } : undefined;
  }
  return oneTranslatedFieldReplaced(args)
    ? translatedFieldRename(args, args.adapter.getCapabilities().dialect)
    : undefined;
}

/**
 * The fields a schema dialog's apply pushes first when a Required or Unique field stops being
 * translated: those fields without their settings. Created with them, the shared column would hold
 * NULL or one placeholder in every entry before the companion transition copies the default
 * language's values in, so the apply pushes this list, runs the transition, and then pushes the
 * real fields to apply the settings. Undefined when no field needs it.
 */
/**
 * The fields that leave translation in this change, named as they are after it. A field the change
 * renames is matched under its new name, so one renamed and made shared in the same change leaves
 * translation too, and its Required or Unique setting waits for the default language's values.
 * The one rule every Builder path uses, the schema dialogs and the schema service's saves alike.
 */
export function fieldsLeavingTranslationUnder(
  oldFields: readonly LeavingFieldLike[],
  newFields: readonly LeavingFieldLike[],
  renamed?: FieldRename | null
): string[] {
  return fieldsLeavingTranslation(underRename(oldFields, renamed), newFields);
}

/** `oldFields` with the field `renamed` names under its new name. */
function underRename<F extends LeavingFieldLike>(
  oldFields: readonly F[],
  renamed: FieldRename | null | undefined
): readonly F[] {
  return renamed
    ? oldFields.map(f =>
        f.name === renamed.from ? { ...f, name: renamed.to } : f
      )
    : oldFields;
}

/**
 * Refuses the Required and Unique settings of fields leaving translation that their default
 * language's values cannot take, asked again right before a schema dialog applies them: the save
 * asked before anything ran, and an entry written since reaches the companion until the column is
 * dropped. Asked once the change's companion RENAME has run, so a renamed field's values are read
 * from the column under its new name. A field whose column an earlier apply already dropped has
 * nothing left to ask.
 *
 * @throws NextlyError `VALIDATION_ERROR` naming each field, the setting its values cannot take,
 *   and how many entries are in the way
 */
export async function refuseLeavingSettingsTheValuesCannotTake(given: {
  adapter: DrizzleAdapter;
  entity: string;
  tableName: string;
  builtBy: ColumnOrigin;
  defaultLocale: string;
  /** See `archiveFieldsLeavingTranslation`'s `languageOrder`. */
  languageOrder?: readonly string[];
  oldFields: readonly LeavingFieldLike[];
  newFields: readonly LeavingFieldLike[];
  renamed?: FieldRename | null;
}): Promise<void> {
  const args = onRow(given);
  const dialect = args.adapter.getCapabilities().dialect;
  const oldFields = underRename(args.oldFields, args.renamed);
  const before = new Map(oldFields.map(f => [f.name, f]));
  const live = new Set(
    await companionColumnNames(args.adapter, args.tableName)
  );
  const leaving = new Set(
    fieldsLeavingTranslation(oldFields, args.newFields).filter(name => {
      const previous = before.get(name);
      const column =
        previous &&
        fieldToLocalizedColumnSpec(previous, dialect, args.builtBy)?.name;
      return column !== undefined && live.has(column);
    })
  );
  if (leaving.size === 0) return;
  const refusals = await refusalsForConstrainedFieldsLeaving({
    adapter: args.adapter,
    dialect,
    tableName: args.tableName,
    builtBy: args.builtBy,
    defaultLocale: args.defaultLocale,
    liveness: copyLiveness(args.languageOrder, live.has("_status")),
    leaving,
    oldFields,
    newFields: args.newFields,
    surface: "builder",
  });
  if (refusals.length > 0) {
    throw NextlyError.validation({
      errors: refusals,
      logContext: { entity: args.entity, fields: refusals.map(r => r.path) },
    });
  }
}

export function fieldsWithLeavingSettingsDeferred<
  F extends LeavingFieldLike,
>(args: {
  oldFields: readonly LeavingFieldLike[];
  newFields: readonly F[];
  wasLocalized: boolean;
  isLocalized: boolean;
  /**
   * The rename the schema dialog's answer decided (`resolveCompanionRename`). A field renamed and
   * made shared leaves translation under its new name, as `archiveFieldsLeavingTranslation`
   * judges it.
   */
  renamed?: FieldRename | null;
}): F[] | undefined {
  if (!args.wasLocalized || !args.isLocalized) return undefined;
  const deferred = withoutLeavingConstraints(
    args.newFields,
    new Set(
      fieldsLeavingTranslationUnder(
        args.oldFields,
        args.newFields,
        args.renamed
      )
    )
  );
  return deferred.some((f, i) => f !== args.newFields[i])
    ? deferred
    : undefined;
}

/**
 * The fields a schema dialog's preview diffs: the ones the apply's first push creates, a Required
 * or Unique field leaving translation without its setting (`fieldsWithLeavingSettingsDeferred`).
 * Diffed with the setting, the dialog would ask how existing rows fill a required column that the
 * copy fills from the default language.
 */
export function fieldsAsFirstPushed<F extends LeavingFieldLike>(args: {
  oldFields: readonly LeavingFieldLike[];
  newFields: readonly F[];
  /** The registry record, which says whether the entity is translated now. */
  entity: { localized?: unknown };
  /** The request's localized flag, when the Builder sent one. */
  requestedLocalized: boolean | undefined;
}): readonly F[] {
  const wasLocalized = args.entity.localized === true;
  return (
    fieldsWithLeavingSettingsDeferred({
      oldFields: args.oldFields,
      newFields: args.newFields,
      wasLocalized,
      isLocalized: args.requestedLocalized ?? wasLocalized,
    }) ?? args.newFields
  );
}

/**
 * Those of `joining` whose storage changes in a way that does not keep every value: stored as the
 * new fields describe them, they do not hold each value the old fields' column holds
 * (`moveKeepsEveryValue`, asked with both kinds). One answer for a first move, whose values would
 * be copied into the new column, and for a retry of a move an earlier apply already made, whose
 * values sit in a column of the new shape: a change the first allows, the retry finishes.
 */
export function joiningFieldsLosingValues(
  joining: readonly string[],
  given: {
    oldFields: readonly LeavingFieldLike[];
    newFields: readonly LeavingFieldLike[];
    builtBy: ColumnOrigin;
  },
  dialect: SupportedDialect
): string[] {
  const args = onRow(given);
  // The values sit in the field's shared column, which a unique field's whole-column key can
  // bound, as the push and `migrate:create` read it from the main table; they move into its
  // translated one.
  const columnOf = (
    field: LeavingFieldLike | undefined,
    shape: "shared" | "translated"
  ) =>
    field === undefined
      ? undefined
      : fieldToLocalizedColumnSpec(field, dialect, args.builtBy, shape);
  const before = new Map(args.oldFields.map(f => [f.name, f]));
  const after = new Map(args.newFields.map(f => [f.name, f]));
  return joining.filter(name => {
    const from = columnOf(before.get(name), "shared");
    const to = columnOf(after.get(name), "translated");
    return (
      storageDiffers(from, to) &&
      !(
        from != null &&
        to != null &&
        moveKeepsEveryValue(
          {
            type: ddlType(from, dialect),
            kind: from.kind,
            length: from.length,
          },
          { type: ddlType(to, dialect), kind: to.kind, length: to.length },
          dialect
        )
      )
    );
  });
}

/**
 * Refuses, before anything changes, a change whose move of a field's values into a new column would
 * lose part of the column they leave (`lossesOnMove`): a comment; a character set or collation
 * other than the receiving column's, or the receiving table's for a column the move adds; or a
 * default the receiving column cannot take (`carriableDefault`, `defaultFitsType`). On SQLite,
 * turning translation off is also refused for a non-constant default (`nonConstantSqliteDefaults`).
 *
 * The fields judged: turning translation on, every translated field, from the main table to the
 * companion; off, every translated field, back again; kept on, only the fields joining it
 * (`fieldsJoiningTranslation`), from the main table to the companion. A field leaving translation
 * while the entity stays translated is not judged here; the leaving-field rules judge its type
 * alone. A change that keeps translation off moves nothing and asks nothing.
 */
export async function refuseTranslationMovesLosingDefinition(given: {
  adapter: DrizzleAdapter;
  /** The entity's main table; the companion is `<tableName>_locales`. */
  tableName: string;
  builtBy: ColumnOrigin;
  oldFields: readonly LeavingFieldLike[];
  newFields: readonly LeavingFieldLike[];
  wasLocalized: boolean;
  isLocalized: boolean;
  surface: TranslationSurface;
}): Promise<void> {
  const args = onRow(given);
  if (!args.wasLocalized && !args.isLocalized) return;
  const dialect = args.adapter.getCapabilities().dialect;
  const turningOn = args.isLocalized;
  // Translation kept on moves only the fields joining it, each as translation turning on would.
  const joining =
    args.wasLocalized && args.isLocalized
      ? new Set(fieldsJoiningTranslation(args.oldFields, args.newFields))
      : undefined;
  // The translated fields on the side where translation holds: their columns are the ones moved.
  const specs = (turningOn ? args.newFields : args.oldFields).flatMap(f => {
    if (!isFieldLocalized(f, true) || joining?.has(f.name) === false) {
      return [];
    }
    const column = fieldToLocalizedColumnSpec(f, dialect, args.builtBy);
    return column ? [{ field: f.name, column }] : [];
  });
  // Nothing moves, so the database is not asked.
  if (specs.length === 0) return;
  const moved = specs.map(m => ({
    field: m.field,
    column: m.column.name,
    spec: m.column,
  }));
  const companion = `${args.tableName}_locales`;
  const [from, to] = turningOn
    ? [args.tableName, companion]
    : [companion, args.tableName];
  const losses = mergeLosses(
    await lossesOnMove(args.adapter.getDrizzle(), dialect, {
      moved,
      from,
      to,
    }),
    // Turning translation off on SQLite restores each column with ADD COLUMN, which takes back
    // only a constant default.
    !turningOn && dialect === "sqlite"
      ? nonConstantSqliteDefaults(
          await liveCompanionColumns(args.adapter, args.tableName),
          specs
        )
      : []
  );
  if (losses.length === 0) return;
  const refusals = refusalsForMovesLosingDefinition({
    losses,
    table: from,
    translation: turningOn ? "on" : "off",
    surface: args.surface,
  });
  throw NextlyError.validation({
    errors: refusals,
    logContext: {
      tableName: args.tableName,
      fields: refusals.map(r => r.path),
    },
  });
}

/**
 * Whether the change takes away exactly one translated field and adds exactly one field, the only
 * shape the rename rule reads as a rename. Asked of the names alone, so a save that renames
 * nothing translated asks the adapter nothing.
 */
function oneTranslatedFieldReplaced(args: {
  oldFields: readonly LeavingFieldLike[];
  newFields: readonly LeavingFieldLike[];
}): boolean {
  const after = new Set(args.newFields.map(f => f.name));
  const before = new Set(args.oldFields.map(f => f.name));
  const removed = args.oldFields.filter(f => !after.has(f.name));
  const added = args.newFields.filter(f => !before.has(f.name));
  return (
    removed.length === 1 &&
    added.length === 1 &&
    isFieldLocalized(removed[0], true)
  );
}

/** A translated field this change renames: its definition before and after. */
interface TranslatedFieldRename {
  from: LeavingFieldLike;
  to: LeavingFieldLike;
}

/**
 * The translated field this change renames, by the main table's rule (`detectFieldRename`), which
 * the companion transition follows too; undefined when no translated field is renamed.
 */
async function translatedFieldRename(
  args: {
    oldFields: readonly LeavingFieldLike[];
    newFields: readonly LeavingFieldLike[];
  },
  dialect: SupportedDialect
): Promise<TranslatedFieldRename | undefined> {
  const { DynamicCollectionSchemaService } = await import(
    "../../dynamic-collections/services/dynamic-collection-schema-service"
  );
  const rename = new DynamicCollectionSchemaService(
    undefined,
    dialect
  ).detectFieldRename(
    args.oldFields as unknown as FieldDefinition[],
    args.newFields as unknown as FieldDefinition[]
  );
  if (!rename || !isFieldLocalized(rename.from, true)) return undefined;
  // The same objects as the change's own lists, so the caller can find the renamed field by
  // identity.
  const from = args.oldFields.find(f => f.name === rename.from.name);
  const to = args.newFields.find(f => f.name === rename.to.name);
  return from && to ? { from, to } : undefined;
}

/** The renamed field's new name when its storage changes too; undefined otherwise. */
function reshaped(
  rename: TranslatedFieldRename,
  builtBy: ColumnOrigin,
  dialect: SupportedDialect
): string | undefined {
  return storageDiffers(
    fieldToLocalizedColumnSpec(rename.from, dialect, builtBy),
    fieldToLocalizedColumnSpec(rename.to, dialect, builtBy)
  )
    ? rename.to.name
    : undefined;
}

/**
 * The renamed field's column under its new name, mapped to the column it has now, for the archive
 * writes made before the rename runs.
 */
function renamedColumn(
  rename: TranslatedFieldRename | undefined,
  builtBy: ColumnOrigin,
  dialect: SupportedDialect
): ReadonlyMap<string, string> | undefined {
  if (!rename) return undefined;
  const from = fieldToLocalizedColumnSpec(rename.from, dialect, builtBy)?.name;
  const to = fieldToLocalizedColumnSpec(
    { ...rename.from, name: rename.to.name },
    dialect,
    builtBy
  )?.name;
  return from && to ? new Map([[to, from]]) : undefined;
}
