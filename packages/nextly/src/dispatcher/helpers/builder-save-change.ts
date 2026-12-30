/**
 * A Single's or a field group's Builder field change, written as its
 * migration through the Builder save writer (`writeCollectionSave`), as a
 * collection's is.
 *
 * Their schema dialogs apply a change with their own push, which knows their
 * translation steps. The writer plans the change's migration and snapshot
 * first, from the database as it stands, so a table no migration records yet
 * is adopted as it is before the change; the push then applies it, and in
 * development the writer records the files applied once the database stands
 * as the snapshot says. So every table a Builder save changes is on record for
 * the migrations after it. The history checks `nextly migrate` runs first are
 * made before anything, so a refusal leaves the table as it was.
 *
 * @module dispatcher/helpers/builder-save-change
 */
import { container } from "../../di/container";
import type {
  BuilderSaveSetup,
  CollectionSave,
  CollectionSaveDeps,
  CollectionSavePreview,
} from "../../domains/schema/builder-save/collection-save";
import { refuseUnansweredDialogQuestions } from "../../domains/schema/builder-save/dialog-questions";
import { partWayPush } from "../../domains/schema/builder-save/landing-push";
import {
  renamedFieldsOf,
  saveOfSchemaChange,
  type SchemaChangeAnswers,
} from "../../domains/schema/builder-save/schema-change-save";
import {
  withoutMovedFields,
  type FieldMoveRequest,
} from "../../domains/schema/field-moves/check-move";
import {
  type PushReason,
  refuseMovesOffTheFile,
} from "../../domains/schema/field-moves/moves-road";
import { refuseTranslatedMovesBeside } from "../../domains/schema/field-moves/plan-moves";
import { NextlyError } from "../../errors/nextly-error";
import type { UiSchemaEntity } from "../../schemas/_zod/ui-schema";
import type { FieldDefinition } from "../../schemas/dynamic-collections";
import { consoleLogger } from "../../shared/types";

import { getAdapterFromDI, getLoggerFromDI } from "./di";
import {
  fieldGroupUsersForMoves,
  movesRefusedFirst,
} from "./readable-field-owners";

/**
 * The Builder save writer, loaded where a save runs: it brings the migration
 * generator and runner, which a dispatcher that saves no schema never needs.
 */
const loadCollectionSave = () =>
  import("../../domains/schema/builder-save/collection-save");
const loadStoppedSave = () =>
  import("../../domains/schema/builder-save/stopped-save");
const loadEntitySave = () =>
  import("../../domains/schema/builder-save/entity-save");

/** The writer's dependencies, or undefined where the app registered no writer. */
export function builderSaveDeps(): CollectionSaveDeps | undefined {
  if (!container.has("builderSaveSetup")) return undefined;
  const setup = container.get<BuilderSaveSetup>("builderSaveSetup");
  const adapter = getAdapterFromDI();
  if (!adapter) {
    throw NextlyError.internal({
      logContext: { reason: "database adapter not initialized" },
    });
  }
  return {
    ...setup,
    adapter,
    logger: getLoggerFromDI() ?? consoleLogger,
    // Development records each file applied, as the Builder does for a
    // collection; elsewhere the deploy's `nextly migrate` applies them.
    applies: process.env.NODE_ENV === "development",
  };
}

/**
 * The history checks a save makes before anything changes: an applied file
 * edited or missing, or an attempt left unfinished, refuses it.
 */
export async function checkBuilderSaveHistory(
  deps: CollectionSaveDeps | undefined
): Promise<void> {
  if (deps === undefined) return;
  const { checkSaveHistory } = await loadCollectionSave();
  await checkSaveHistory(deps);
}

/**
 * Apply a change through `apply` (the dialog's push) and write it as the
 * entity's migration: in development the writer runs `apply` and records the
 * files applied, or runs the files themselves where `fileRoad` says the push
 * carries no values; elsewhere it writes them and `apply` runs after, as the
 * dialog applies a change today, for the deploy's `nextly migrate` to find
 * done. Without a writer, `apply` alone runs. The history was checked first.
 */
export async function writeBuilderSchemaChange(
  deps: CollectionSaveDeps | undefined,
  apply: () => Promise<unknown>,
  change: {
    kind: "single" | "fieldGroup";
    slug: string;
    table: string;
    /**
     * The entity as the registry stores it, every setting included: what the
     * save starts from where the definition file does not list it yet.
     */
    stored: UiSchemaEntity;
    fields: readonly FieldDefinition[];
    localized: boolean;
    answers: SchemaChangeAnswers;
    /** A Single's junction statements and relationship keys (`entityRelations`). */
    junctions?: NonNullable<CollectionSave["junctions"]>;
    keys?: NonNullable<CollectionSave["keys"]>;
    /** The fields the save moves into or out of a group, whose values its file keeps. */
    moves?: readonly FieldMoveRequest[];
  },
  /**
   * Whether `apply`'s push has landed (`landingPush`): a failure after it,
   * such as a companion reconcile, leaves the main table changed, so the
   * files describing that change are kept, recorded applied nowhere, and the
   * failure is thrown saying the database holds part of the change, naming
   * the kept files and what to run next.
   */
  landed?: () => boolean,
  /**
   * The save's own migration file in place of `apply` in development, where `pushWhen` answers
   * false (`pushCarriesValues`): the writer runs it as `nextly migrate` runs one, in tries over a
   * busy table and on SQLite with foreign keys off, and records it applied; `afterFile` then
   * brings what the file does not reach in step (the companion's reconcile, planned from the
   * companion as the file left it). A failure of `afterFile` leaves the file recorded applied.
   *
   * `registry`, the caller's registry write for the save, runs inside the last file's
   * transaction, after its ledger row, so the change and the row the registry keeps of it commit
   * or roll back together, and a failed write leaves the save as it was. On every other road the
   * caller writes it after this returns. It is handed the fields the row records: the save's, or,
   * where the file stops part way and is settled to what of it applied, those that applied.
   */
  fileRoad?: {
    pushWhen: () => Promise<boolean>;
    afterFile: () => Promise<void>;
    /**
     * The questions the push asks before it changes anything, asked of the save's file where it
     * runs instead, before anything is written: a rename the request does not answer, or a drop it
     * does not confirm, refuses the save as the push refuses it (`refuseUnansweredDialogQuestions`).
     */
    questions?: (moved: readonly string[]) => Promise<void>;
    registry?: (fields: readonly FieldDefinition[]) => Promise<void>;
    /**
     * After `registry`, for a file that stopped part way and was settled to what applied: what
     * the caller does after an apply (its runtime tables), given the fields the row recorded.
     */
    settled?: (fields: readonly FieldDefinition[]) => void;
  }
): Promise<{ registryWritten: boolean }> {
  // Asked at most once: it reads the live table.
  let pushes: Promise<boolean> | undefined;
  const pushesNow = () =>
    (pushes ??=
      fileRoad === undefined ? Promise.resolve(true) : fileRoad.pushWhen());
  // A save that moves fields keeps their values only through its own file: one the push would
  // apply instead is refused before anything is written, in every environment alike.
  await refuseMovesOffTheFile({
    moves: change.moves ?? [],
    writes: deps !== undefined,
    kind: change.kind,
    // The stored entity's flag against the save's: a save turning translation on or off.
    translationChanges: (change.stored.localized === true) !== change.localized,
    pushReason: () => entityPushReason(deps, pushesNow),
    refusedFirst: travelling =>
      movesRefusedFirst(deps?.adapter, travelling, {
        before: change.stored.fields as unknown as FieldDefinition[],
        after: change.fields,
        localized: change.localized,
      }),
  });
  if (deps === undefined) {
    await countedWithoutWriter(change, apply);
    return { registryWritten: false };
  }
  // Asked before the save writes anything, as a change reaching a relation's storage is judged
  // against the live table; only where the answer is used, a save the writer runs.
  const runsFile =
    deps.applies && fileRoad !== undefined && !(await pushesNow());
  const save = await entitySaveOf(deps, change);
  // Outside development the push runs after the files are written (`appliedAfter`) and asks only of
  // the main table's columns, while the translations table's and the link tables' drops follow it:
  // the questions are asked there too, before anything is written, as the collection's road asks.
  // They are told the columns the save's planned moves carry into a group, which are not drops.
  if (runsFile || !deps.applies) {
    const questions = fileRoad?.questions;
    if (questions !== undefined) {
      const { movedColumnsOf } = await loadCollectionSave();
      await questions(movedColumnsOf(deps, save, change.table));
    }
  }
  const { writeEntitySave } = await loadEntitySave();
  if (runsFile) {
    const registry = fileRoad.registry;
    const { appliedFieldsOf } = await loadStoppedSave();
    await writeEntitySave(deps, save, apply, {
      runsFile: true,
      ...(registry === undefined
        ? {}
        : {
            inLastTransaction: () => registry(change.fields),
            // A file that stops part way is settled to what of it applied: the row then records
            // the fields as far as the database holds them.
            onSettled: async report => {
              const applied = appliedFieldsOf(
                change.stored.fields as unknown as FieldDefinition[],
                change.fields,
                report
              );
              await registry(applied);
              fileRoad.settled?.(applied);
            },
          }),
    });
    await fileRoad.afterFile();
    return { registryWritten: fileRoad.registry !== undefined };
  }
  // A failure after the push landed keeps the files, and is told as a collection's is: what the
  // database holds, the files kept and what to run next (`partWayPush`).
  const pushed = partWayPush(async onLanded => {
    try {
      await apply();
    } finally {
      if (landed?.() === true) onLanded();
    }
  });
  const written = await writeEntitySave(deps, save, pushed.appliedBy);
  pushed.throwIfFailed(
    written?.files ?? [],
    written?.checked,
    written?.settleFailure
  );
  return { registryWritten: false };
}

/**
 * `apply`, the push of a save no migration writer runs, with the counts the person confirmed
 * compared just before it deletes the removed fields' values, as a collection's push without a
 * writer compares them: refused, with nothing deleted, where a count changed. The entity is held
 * from before the count until the push has ended (`countedThroughApply`). Without counts, or with
 * no adapter to count through, `apply` alone, as before.
 */
async function countedWithoutWriter(
  change: Parameters<typeof writeBuilderSchemaChange>[2],
  apply: () => Promise<unknown>
): Promise<void> {
  const adapter = getAdapterFromDI();
  const confirmed = change.answers.confirmedDeletions;
  if (adapter === undefined || confirmed === undefined) {
    await apply();
    return;
  }
  const [{ countedThroughApply, saveKindOf }, { deletionHoldOf }] =
    await Promise.all([
      loadCollectionSave(),
      import("../../domains/schema/builder-save/deletion-counts"),
    ]);
  const hold = deletionHoldOf({
    dialect: adapter.getCapabilities().dialect,
    tableName: change.table,
    localized: change.stored.localized === true,
    previous: change.stored.fields as unknown as FieldDefinition[],
    next: change.fields,
    renamed: renamedFieldsOf(change.answers.renameResolutions ?? []),
    confirmed,
    // Where the kind keeps a removed many-to-many's values: a field group in its own row.
    builtBy: saveKindOf(change.kind).builtBy,
  });
  await countedThroughApply(
    adapter,
    { kind: change.kind, slug: change.slug },
    hold,
    apply,
    getLoggerFromDI() ?? consoleLogger
  );
}

/**
 * A save's fields before and after, as a translations preflight that reads the definitions takes
 * them: without the fields it moves (`withoutMovedFields`), whose text its own file carries. A move
 * whose group starts or stops keeping other text in the same save is refused first, with its own
 * words (`refuseTranslatedMovesBeside`), where the preflight would refuse the same save for the
 * text it sees left behind.
 */
export function preflightFieldsOf(
  oldFields: readonly FieldDefinition[],
  newFields: readonly FieldDefinition[],
  moves: readonly FieldMoveRequest[],
  /** Whether the entity keeps its translatable values per language after the save. */
  localized: boolean
): { oldFields: FieldDefinition[]; newFields: FieldDefinition[] } {
  refuseTranslatedMovesBeside({
    before: oldFields,
    after: newFields,
    moves,
    localized,
  });
  const { before, after } = withoutMovedFields(
    { before: oldFields, after: newFields },
    moves
  );
  return { oldFields: before, newFields: after };
}

/**
 * Why a Single's or a field group's save goes to its push rather than its migration file
 * (`PushReason`): outside development every one does, as the push applies the change once the file
 * is written and the deploy finds it done; in development, one whose values only the push carries
 * (`pushes`, asked only there).
 */
export async function entityPushReason(
  deps: CollectionSaveDeps | undefined,
  pushes: () => Promise<boolean>
): Promise<PushReason> {
  if (deps !== undefined && !deps.applies) return "applied-directly";
  return (await pushes()) ? "carries-values" : null;
}

/** The entity's save as the definition file and its stored row describe it, with its moves. */
async function entitySaveOf(
  deps: CollectionSaveDeps,
  change: Parameters<typeof writeBuilderSchemaChange>[2]
): Promise<CollectionSave> {
  const { definitionBeforeSave } = await import(
    "../../domains/schema/builder-save/definition-before"
  );
  const definition = await definitionBeforeSave(deps);
  const row = {
    labels: change.stored.labels,
    fields: change.stored.fields as unknown as FieldDefinition[],
  };
  return withMoves(
    saveOfSchemaChange({ ...change, row, definition }).save,
    change.moves,
    deps.adapter
  );
}

/**
 * A Single's or a field group's dialog questions, as its file road asks them before anything is
 * written (`refuseUnansweredDialogQuestions`), told the columns the save's planned moves carry
 * into a group, which are not drops. One builder for both dialogs.
 */
export function entityDialogQuestions(
  args: Omit<
    Parameters<typeof refuseUnansweredDialogQuestions>[0],
    "renameResolutions" | "eventResolutions" | "legacy" | "moved"
  > & {
    renameResolutions:
      | Parameters<
          typeof refuseUnansweredDialogQuestions
        >[0]["renameResolutions"]
      | undefined;
    eventResolutions:
      | Parameters<
          typeof refuseUnansweredDialogQuestions
        >[0]["eventResolutions"]
      | undefined;
    legacy: Parameters<typeof refuseUnansweredDialogQuestions>[0]["legacy"];
  }
): (moved: readonly string[]) => Promise<void> {
  const { legacy, ...rest } = args;
  return moved =>
    refuseUnansweredDialogQuestions({
      ...rest,
      renameResolutions: args.renameResolutions ?? [],
      eventResolutions: args.eventResolutions ?? [],
      ...(legacy === undefined ? {} : { legacy }),
      moved,
    });
}

/**
 * The save with the fields it moves, whose statements its file carries, and who uses each field
 * group, which a move into or out of one is refused naming; as it was without any. The one place
 * a Builder save is given its moves, for the collection's road as for the Single's and the field
 * group's.
 */
export async function withMoves(
  save: CollectionSave,
  moves: readonly FieldMoveRequest[] | undefined,
  adapter: CollectionSaveDeps["adapter"]
): Promise<CollectionSave> {
  if (moves === undefined || moves.length === 0) return save;
  // Checked against the fields before the save and after it, as the planner checks them.
  const fieldGroupUsers = await fieldGroupUsersForMoves(adapter, moves, {
    before: (save.previous?.fields ?? []) as FieldDefinition[],
    after: (save.entity?.fields ?? []) as FieldDefinition[],
  });
  return {
    ...save,
    moves,
    ...(fieldGroupUsers === undefined ? {} : { fieldGroupUsers }),
  };
}

/**
 * What the save would write beyond the person's change, for the schema
 * dialog's review to show before they confirm: each conversion an adoption
 * makes, each fill and each delete (`previewCollectionSave`). A conversion
 * shown here is one the dialog can acknowledge, which the save then writes.
 * None without a writer.
 */
export async function reviewBuilderSchemaChange(
  deps: CollectionSaveDeps | undefined,
  change: Parameters<typeof writeBuilderSchemaChange>[2]
): Promise<BuilderSaveReview> {
  if (deps === undefined) return NOTHING_TO_REVIEW;
  const save = await entitySaveOf(deps, change);
  const { previewCollectionSave } = await loadCollectionSave();
  return reviewOf(await previewCollectionSave(deps, save));
}

/**
 * What a save's review shows beside the change: each line, and each conversion by the key its
 * apply confirms it by (`acknowledgedConversions`), which the Builder sends back once the person
 * confirms the review.
 */
export type BuilderSaveReview = Pick<
  CollectionSavePreview,
  "notices" | "conversions"
>;

/** The review of a save with no writer: nothing beyond the change. */
export const NOTHING_TO_REVIEW: BuilderSaveReview = {
  notices: [],
  conversions: [],
};

/** The review a save's preview gives. */
export function reviewOf(preview: CollectionSavePreview): BuilderSaveReview {
  return { notices: preview.notices, conversions: preview.conversions };
}
