import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { NextlyError } from "../../../errors/nextly-error";
import type { VersionScopeKind } from "../../../schemas/versions/types";
import { VERSIONS_TABLE } from "../../../schemas/versions/types";
import type { ColumnSpec } from "../../schema/pipeline/diff/types";
import type { ColumnOrigin } from "../../schema/services/field-column-descriptor";
import { fieldsStoredOnRow } from "../../schema/services/field-column-descriptor";
import { isFieldLocalized } from "../classify-fields";
import { keepsTranslationsInside } from "../shared-structure";

import { carriedDefinition } from "./carried-definition";
import {
  companionUniqueIndexName,
  companionUniqueIndexChanges,
  translatedColumnNames,
  uniqueTranslatedColumns,
} from "./companion-unique-indexes";
import { ddlType, lit, q } from "./ddl-types";
import {
  deriveCompanionSpec,
  deriveCompanionTableSpec,
} from "./derive-companion-spec";
import {
  disableKeepingOverlaysRefusal,
  overlayLeftBehindRefusal,
} from "./disable-keeping-overlays";
import { storageDiffers } from "./field-leaves-translation-rules";
import { fieldToLocalizedColumnSpec } from "./field-to-column-spec";
import {
  archiveOwnerOf,
  buildFieldLeavesTranslationArchiveStatement,
  buildFieldLeavesTranslationStatements,
  buildLocalizationDownStatements,
  copyLiveness,
} from "./generate-down";
import {
  buildCompanionCreateOnlySql,
  buildLocalizationUpStatements,
  buildOverlaySeedStatements,
  type LocalizationUpOptions,
  COMPANION_UPDATED_AT_COLUMN,
  companionUpdatedAtDdl,
} from "./generate-up";
import type { I18nTransitionKind } from "./transition-state";

/** One field renamed in a change: its name before and after. */
export interface FieldRename {
  from: string;
  to: string;
}

/** Minimal field shape the companion reconciler needs. Structurally compatible with FieldDefinition. */
export interface CompanionFieldLike {
  name: string;
  type: string;
  localized?: boolean;
}

/** A repeater or group keeping one structure in every language with its text in an overlay. */
function keepsOverlay(field: CompanionFieldLike): boolean {
  return keepsTranslationsInside(field, true);
}

/**
 * The refusal of turning translation off for an entity whose repeaters or groups keep their text
 * per language (`disableKeepingOverlaysRefusal`): each container named by its overlay column on
 * the translations table, as a migration file's refusal names it from the snapshot. Only a column
 * the companion has (`liveCompanionColumns`, where read) is named, since one never made holds no
 * text to lose. `undefined` where there is none. Asked before a Builder save changes anything
 * (`archiveFieldsLeavingTranslation`), and again where the change is planned.
 */
export function disableDroppingOverlays(args: {
  slug: string;
  kind: I18nTransitionKind;
  oldFields: readonly CompanionFieldLike[];
  dialect: SupportedDialect;
  builtBy: ColumnOrigin;
  liveCompanionColumns?: readonly string[];
}): NextlyError | undefined {
  const live =
    args.liveCompanionColumns === undefined
      ? undefined
      : new Set(args.liveCompanionColumns);
  // Read from the fields a row holds, a group with no name's among them: its overlay is the
  // row's too, and a disable must refuse to drop it like a top-level overlay.
  const containers = fieldsStoredOnRow(args.oldFields)
    .filter(keepsOverlay)
    .flatMap(field => {
      const column = fieldToLocalizedColumnSpec(
        field,
        args.dialect,
        args.builtBy
      );
      return column && (live === undefined || live.has(column.name))
        ? [column.name]
        : [];
    });
  return disableKeepingOverlaysRefusal(
    { kind: args.kind, slug: args.slug },
    containers
  );
}

/**
 * The refusal of a change, translation staying on, that leaves a repeater or group which kept its
 * text per language with nothing inside it translated (`overlayLeftBehindRefusal`): the field is
 * still there under its name and is no longer a container keeping its text inside, so its overlay
 * column would be dropped as removed, with every language's text in it, while its structure on the
 * main table was stored without that text. A container removed outright, or one still keeping
 * text, is not named. Only a column the companion has (`liveCompanionColumns`, where read) is
 * named. Asked before a Builder save changes anything (`archiveFieldsLeavingTranslation`), and
 * again where the change is planned.
 */
export function overlaysLeftBehind(args: {
  slug: string;
  kind: I18nTransitionKind;
  oldFields: readonly CompanionFieldLike[];
  newFields: readonly CompanionFieldLike[];
  dialect: SupportedDialect;
  builtBy: ColumnOrigin;
  liveCompanionColumns?: readonly string[];
}): NextlyError | undefined {
  const live =
    args.liveCompanionColumns === undefined
      ? undefined
      : new Set(args.liveCompanionColumns);
  const rowNew = fieldsStoredOnRow(args.newFields);
  const after = new Map(rowNew.map(field => [field.name, field]));
  // Read from the fields a row holds, a group with no name's among them: its overlay is the
  // row's too, and a disable must refuse to drop it like a top-level overlay.
  const containers = fieldsStoredOnRow(args.oldFields)
    .filter(keepsOverlay)
    .flatMap(field => {
      const now = after.get(field.name);
      if (now === undefined || keepsOverlay(now)) return [];
      const column = fieldToLocalizedColumnSpec(
        field,
        args.dialect,
        args.builtBy
      );
      return column && (live === undefined || live.has(column.name))
        ? [column.name]
        : [];
    });
  return overlayLeftBehindRefusal(
    { kind: args.kind, slug: args.slug },
    containers
  );
}

/**
 * The fields with a column on a translated entity's companion: each translated field
 * (`isFieldLocalized`), and each repeater or group whose text is kept per language in its overlay
 * column (`keepsTranslationsInside`), its structure staying on the main table. The start creates
 * the table with the same columns (`ensureCompanionTable`), so a Builder save and a start agree.
 */
function companionFieldsOf<F extends CompanionFieldLike>(
  fields: readonly F[]
): F[] {
  // Read from the fields a row holds: a group with no name lays its translated field out on the
  // row, so the companion judges it there, as the row's own.
  return fieldsStoredOnRow(fields).filter(
    f => isFieldLocalized(f, true) || keepsOverlay(f)
  );
}

export interface ReconcileCompanionArgs {
  /** Collection slug (used for the companion spec / index names). */
  slug: string;
  /**
   * Every column this database's companion has, when the caller read it. A field leaving
   * translation whose column is no longer there was moved by an earlier apply that stopped before
   * the registry recorded it, so there is nothing to copy or drop. Unknown when left out.
   */
  liveCompanionColumns?: readonly string[];
  /**
   * Which kind of entity `slug` names, recorded with the archive rows this change writes. Needed
   * only with `sharedAfter`, the one case that archives here; refused without it there.
   */
  kind?: I18nTransitionKind;
  /** Main data table name, e.g. `dc_posts`. The companion is `<tableName>_locales`. */
  tableName: string;
  /** Translatable fields present BEFORE this change (already resolved as localized). */
  oldLocalized: CompanionFieldLike[];
  /** Translatable fields present AFTER this change (already resolved as localized). */
  newLocalized: CompanionFieldLike[];
  dialect: SupportedDialect;
  /** Whether the collection has Draft/Published → companion carries a per-locale `_status`. */
  status: boolean;
  /**
   * Which builder made the main table. A companion column mirrors the main table's, so it is
   * described as whatever built that one; deciding it locally left a translatable field bounded on
   * the companion while the same declaration was unbounded on the main table.
   */
  builtBy: ColumnOrigin;

  /**
   * Whether the companion `<tableName>_locales` table already exists in the live DB.
   * The caller performs the existence check (e.g. `adapter.tableExists`) so this helper
   * stays pure and unit-testable.
   */
  companionExists: boolean;
  /**
   * Whether the EXISTING companion physically has the `_status` column. Only meaningful when
   * `companionExists`. When provided and it disagrees with `status`, the reconcile ADDs `_status`
   * (Draft/Published toggled on after the companion was created) or DROPs it (toggled off), so a
   * later status change on an already-localized entity keeps the companion in step. The caller
   * introspects it; omit it to leave `_status` untouched (backwards-compatible default).
   */
  companionHasStatus?: boolean;
  /**
   * Whether the EXISTING companion physically has the `_updated_at` column. Only
   * meaningful when `companionExists`.
   *
   * Three-valued on purpose. `false` means introspection looked and the column is not there, so
   * the reconcile ADDs it and seeds it from version history. `undefined` means the caller did not
   * look, which is NOT the same claim — emitting an unconditional `ADD COLUMN` for a caller that
   * never introspected would fail on every companion that already has it, and `ADD COLUMN` is not
   * idempotent on any of the three dialects.
   */
  companionHasUpdatedAt?: boolean;
  /**
   * Which version scope this entity's history is recorded under, enabling the `_updated_at`
   * back-fill. Omit to ADD the column without seeding it.
   *
   * Omission is the honest default rather than a shortcut: a FIELD GROUP has no version scope, so
   * there is no per-locale history to read and NULL — UNKNOWN — is the true answer for it. Staleness
   * covers collections only: nothing surfaces the signal for a Single, so seeding one would
   * populate a column no screen reads. Extending it is this argument gaining one more caller.
   */
  versionScope?: VersionScopeKind;
  /**
   * Default locale code. When supplied, ADDing `_status` also back-fills the DEFAULT-locale
   * companion row's `_status` from the main row's `status`, so the default locale (whose status
   * IS the main row's) does not get stranded at the column default `'draft'` while the main row is
   * already published. Omit to skip the back-fill (e.g. a migrate path with no live default locale).
   */
  defaultLocale?: string;
  /**
   * Back-fill EVERY language's `_status` from the main row's `status` when `_status` is added, not
   * only the default language's. For a translation turned on under
   * `experimental.perLanguageStorage`: the values were per language already, and every language was
   * published with the entry until now, so each takes the entry's state.
   */
  statusFromEntryInEveryLanguage?: boolean;
  /**
   * The site's languages in its order, which decides, with `companionHasStatus`, the language a
   * field leaving translation takes its shared value from (`copyLiveness`). Omitted, the default
   * language's value, else the first by code.
   */
  languageOrder?: readonly string[];
  /**
   * Names of fields that leave the companion because they stop being translated while still
   * existing as shared fields. Before such a column is dropped, its non-default values are
   * archived and the default language's value is copied onto main's column of the same name
   * (`buildFieldLeavesTranslationStatements`), which needs `defaultLocale`. A translated field
   * removed outright is not listed and is dropped as before.
   */
  sharedAfter?: readonly string[];
  /**
   * The archive rows of the `sharedAfter` fields were written by the caller before the main table
   * changed, so only the copy of the default language's value and the drop are emitted here.
   */
  sharedAfterArchived?: boolean;
  /**
   * Names of fields that join translation in this change, whose companion columns the caller has
   * already added and filled before the main table lost them
   * (`buildFieldsJoiningTranslationStatements`). Their ADD is not repeated here.
   */
  joinedBefore?: readonly string[];
  /**
   * Companion columns THIS database already carries for fields the change adds as translated. A
   * save that MySQL, which commits each schema statement, refused part-way leaves such a column
   * while the registry still lacks the field, so the next save must not add it again. Describes
   * one database only: a migration file is planned without it (`buildCompanionTransitionPlans`).
   */
  presentOnCompanion?: readonly string[];
  /**
   * Copy each `sharedAfter` field's default-language values onto main and keep its companion
   * column, whose archive and drop the caller runs later (`heldLeavingColumnDrops`).
   */
  holdLeavingDrops?: boolean;
}

/**
 * The fields of a translated entity that stop being translated in this change while staying in
 * it as shared fields: translated in `oldFields`, present in `newFields`, shared there. Their
 * companion columns are dropped, so their values have to move first; a translated field removed
 * outright is not one of them.
 *
 * One answer for every caller that has to know: the companion transition that moves the values,
 * the main-table diff that gives them a column, and the archive check that runs before either.
 */
export function fieldsLeavingTranslation(
  oldFields: readonly CompanionFieldLike[],
  newFields: readonly CompanionFieldLike[]
): string[] {
  // Read from the fields a row holds: a group with no name lays its fields out on the row, so a
  // child that stops being translated leaves translation exactly as a top-level field does.
  const oldRow = fieldsStoredOnRow(oldFields);
  const newRow = fieldsStoredOnRow(newFields);
  const nowShared = new Set(
    newRow.filter(f => !isFieldLocalized(f, true)).map(f => f.name)
  );
  return oldRow
    .filter(f => isFieldLocalized(f, true) && nowShared.has(f.name))
    .map(f => f.name);
}

/**
 * i18n: build the DDL that evolves a localized collection's companion `<table>_locales`
 * table to match its translatable fields — the single source of truth shared by every
 * schema path (the builder-canvas apply pipeline and the programmatic update path).
 *
 * The companion is intentionally excluded from the drizzle-kit push/diff (managed-tables
 * `isCompanionTable`), so it MUST be provisioned out-of-band by this helper:
 *   - companion missing → emit the create-only CREATE TABLE (returns "" if there are no
 *     translatable fields yet, e.g. a localized collection created with no localized field).
 *   - companion present → ADD newly-translatable columns and DROP removed ones.
 *
 * Returns "" when there is nothing to do, so callers can guard with `if (sql)`.
 */
export function buildCompanionReconcileSql(
  args: ReconcileCompanionArgs
): string {
  return buildCompanionReconcileStatements(args)
    .map(stmt => `${stmt};`)
    .join("\n");
}

/**
 * Statement-array form of {@link buildCompanionReconcileSql}: each element is one complete DDL
 * statement WITHOUT a trailing `;`. Runtime executors iterate these and run them individually,
 * which is more robust than splitting the joined string on `;` (a semicolon inside a future
 * column default or comment would otherwise fragment a statement). Empty when nothing to do.
 */
/**
 * Seed `_updated_at` on an existing companion from version history.
 *
 * Returns nothing without a `versionScope`, and that is how "collections only" is expressed:
 * `nextly_versions` records `collection`, `single` and `page`, but a FIELD GROUP has no version
 * scope at all, so there is no history to read and the column correctly stays NULL.
 *
 * ## Why this back-fill and not a simpler one
 *
 * `ADD COLUMN … DEFAULT CURRENT_TIMESTAMP`, or a copy from `main.updated_at`, would give every
 * row of a parent the SAME value. Source and target then compare EQUAL, so every stale
 * translation on the site reads as fresh — the feature would ship reporting a clean backlog on
 * exactly the sites that need it, and nothing would look wrong. Version history is the only
 * source that differs PER LOCALE, which is the entire requirement.
 *
 * ## Why it is safe to run unattended, when `_status`'s back-fill is not
 *
 * The `_status` pair below refuses to run outside a supervised migration because ADD-then-
 * back-fill cannot be retried from physical shape alone: if the ADD lands and the UPDATE does
 * not, every later run sees the column present, concludes the table is in step, and leaves
 * published content reading as draft.
 *
 * This pair does not have that weakness. A partial apply leaves NULL, NULL means UNKNOWN, and
 * UNKNOWN is already a state the staleness comparison answers safely — it never reports "fine".
 * `WHERE _updated_at IS NULL` makes the UPDATE idempotent, so a later run finishes the job
 * rather than skipping it. The failure degrades to the answer the design already gives instead
 * of to a false one.
 *
 * ## What it seeds from, and the limit that follows
 *
 * "This locale had a durable version", NOT "this locale's translatable content changed" — and
 * those differ. A version row records what the document WAS, not which columns moved, so a
 * shared-field-only edit made while in the source language looks here like a source content
 * change and can flag a translation that is in fact current.
 *
 * The largest such case is already excluded rather than tolerated: the publish path records its
 * version with `locale: null`, and this statement requires `versions.locale = <companion>._locale`,
 * so a publish contributes to no locale's stamp. What remains is the shared-field edit.
 *
 * Not fixed, because the fix is not available at this layer: distinguishing a version that
 * changed companion content needs a comparison between consecutive snapshots, which is not one
 * portable UPDATE across PostgreSQL, MySQL and SQLite — and three dialect-specific JSON
 * traversals inside the statement whose failure mode is silently plausible timestamps is a worse
 * trade than the error they remove.
 *
 * Accepted rather than avoided, and the alternative is worth naming: seeding nothing leaves
 * pre-migration chronology unknown, so an established site sees an empty worklist on the day it
 * upgrades and fills in only as each language is next saved — the feature not working for exactly
 * the content that has had time to go stale. The error kept in its place is bounded to rows that
 * predate the migration, runs in one direction, and clears the moment that language is saved.
 *
 * ## What it deliberately does not do
 *
 * ## Durable versions only, because the runtime counts only durable writes
 *
 * `version_no IS NOT NULL` excludes working drafts and autosaves, and the exclusion is what keeps
 * this statement answering the same question the write path does. The collection write path gates
 * its companion upsert on `!storeAsWorkingDraft`, so a held draft never reaches the companion at
 * all — while it does leave a version row behind. Counting those rows here would seed a source
 * locale's timestamp from an edit the companion never received, so a target translated before
 * that draft would be reported stale by the migration and NOT by an identical draft written after
 * it. Same document, same facts, different answer depending on when the upgrade ran.
 *
 * `nextly_versions.locale` is NULL for a snapshot taken while the document was not localized,
 * and such a snapshot holds the DEFAULT language's content — so those rows are arguably evidence
 * for the default locale's timestamp. They are not read here: matching them could only raise the
 * SOURCE side of the comparison, which is the side that makes a row stale, and manufacturing a
 * "needs review" out of a pre-localization snapshot is a worse failure than leaving the value
 * unknown. Stated rather than merely omitted, so a later author decides it with the fact rather
 * than rediscovering it.
 */
export function buildUpdatedAtBackfill(args: {
  companionTable: string;
  slug: string;
  dialect: SupportedDialect;
  versionScope: VersionScopeKind | undefined;
}): string[] {
  const { companionTable, slug, dialect, versionScope } = args;
  if (versionScope === undefined) return [];
  const comp = q(companionTable, dialect);
  const versions = q(VERSIONS_TABLE, dialect);
  return [
    `UPDATE ${comp} SET ${q(COMPANION_UPDATED_AT_COLUMN, dialect)} = ` +
      `(SELECT MAX(${versions}.${q("created_at", dialect)}) FROM ${versions} ` +
      `WHERE ${versions}.${q("scope_kind", dialect)} = ${lit(versionScope)} ` +
      `AND ${versions}.${q("scope_slug", dialect)} = ${lit(slug)} ` +
      `AND ${versions}.${q("entry_id", dialect)} = ${comp}.${q("_parent", dialect)} ` +
      `AND ${versions}.${q("locale", dialect)} = ${comp}.${q("_locale", dialect)} ` +
      `AND ${versions}.${q("version_no", dialect)} IS NOT NULL) ` +
      `WHERE ${comp}.${q(COMPANION_UPDATED_AT_COLUMN, dialect)} IS NULL`,
  ];
}

/**
 * The ADDs for translated fields new to an existing companion, skipping any column this database
 * already has (`presentOnCompanion`), so a re-save after a part-applied one does not add it twice.
 */
function addedCompanionColumnStatements(
  args: ReconcileCompanionArgs,
  oldNames: ReadonlySet<string>,
  companionTable: string
): string[] {
  const { dialect, builtBy } = args;
  const present = new Set(args.presentOnCompanion ?? []);
  const live =
    args.liveCompanionColumns === undefined
      ? undefined
      : new Set(args.liveCompanionColumns);
  const added: string[] = [];
  // Containers already there whose overlay this database's companion lacks: their text is on the
  // main table, so the default language's overlay is seeded from it once the column is added.
  const seeded: string[] = [];
  for (const f of args.newLocalized) {
    const col = fieldToLocalizedColumnSpec(f, dialect, builtBy);
    // A column the companion already has is never added again: a save's own migration file made
    // it (an overlay column a Builder save's file carries), or an earlier save that stopped did.
    if (col == null || present.has(col.name) || live?.has(col.name)) continue;
    // A container this database's companion holds no overlay for yet (one made before overlays
    // were kept) gains it, though the field was already there.
    const overlayMissing = live !== undefined && keepsOverlay(f);
    if (oldNames.has(f.name) && !overlayMissing) continue;
    added.push(
      `ALTER TABLE ${q(companionTable, dialect)} ADD COLUMN ${q(col.name, dialect)} ${ddlType(col, dialect)}`
    );
    if (oldNames.has(f.name) && overlayMissing) seeded.push(col.name);
  }
  if (seeded.length === 0 || args.defaultLocale === undefined) return added;
  return [
    ...added,
    // The one seed every road adding an overlay to a container with text on main takes.
    ...buildOverlaySeedStatements(
      {
        dialect,
        mainTable: args.tableName,
        companionTable,
        defaultLocale: args.defaultLocale,
      },
      seeded,
      { status: args.status }
    ),
  ];
}

export function buildCompanionReconcileStatements(
  args: ReconcileCompanionArgs
): string[] {
  const { slug, kind, tableName, newLocalized, dialect, status, builtBy } =
    args;
  const companionTable = `${tableName}_locales`;

  if (!args.companionExists) {
    // First translatable field on this collection (or fresh localized create): materialize
    // the whole companion, with the overlay column of each repeater or group among
    // `newLocalized` that keeps translations inside. Null when there is nothing to hold, in
    // which case there is nothing to create yet.
    const spec = deriveCompanionTableSpec({
      slug,
      kind,
      dbName: tableName,
      fields: newLocalized,
      dialect,
      defaultLocale: "en", // unused for the create-only statement (no seed rows)
      collectionLocalized: true,
      status,
      builtBy,
    });
    // The create-only helper terminates with `;`; strip it so this stays a bare statement.
    return spec ? [buildCompanionCreateOnlySql(spec).replace(/;\s*$/, "")] : [];
  }

  return [
    ...companionColumnDeltaStatements(args, companionTable),
    ...companionUpdatedAtStatements(args, companionTable),
    ...companionStatusStatements(args, companionTable),
  ];
}

/**
 * The companion's column delta: ADD for each newly translated field (one that joined translation
 * already has its column, added and filled before main lost its value), and for each field that is
 * no longer translated, its DROP, after its values are kept when it stays as a shared field.
 */
function companionColumnDeltaStatements(
  args: ReconcileCompanionArgs,
  companionTable: string
): string[] {
  // A field that joined translation already has its column, added and filled before main lost it.
  const alreadyThere = new Set([
    ...args.oldLocalized.map(f => f.name),
    ...(args.joinedBefore ?? []),
  ]);
  return [
    ...addedCompanionColumnStatements(args, alreadyThere, companionTable),
    ...companionColumnDrops(args, companionTable),
  ];
}

function companionColumnDrops(
  args: ReconcileCompanionArgs,
  companionTable: string
): string[] {
  const held = args.holdLeavingDrops === true;
  return removedCompanionColumns(args).flatMap(({ field, column, leaving }) => {
    // Held: the values are copied now, so the shared column can take its settings, and the
    // column stays until `heldLeavingColumnDrops`.
    if (leaving && held) {
      return keepLeavingFieldValues(args, companionTable, field, column, {
        copyOnly: true,
      });
    }
    return [
      ...(leaving
        ? keepLeavingFieldValues(args, companionTable, field, column)
        : []),
      dropCompanionColumn(args.dialect, companionTable, column),
    ];
  });
}

/**
 * `drops` with the translations table locked against writes first, on PostgreSQL, for the rest of
 * the transaction they run in. Without it a value written to a leaving column after its final copy
 * and before its drop would be lost; held, such a write waits and then fails on the dropped column.
 * Reads go on. MySQL commits each schema statement, so no transaction can hold the lock across the
 * drop there, and SQLite's one connection runs nothing beside the drops.
 */
function lockedAgainstWrites(
  dialect: SupportedDialect,
  companionTable: string,
  drops: string[]
): string[] {
  if (dialect !== "postgresql" || drops.length === 0) return drops;
  return [
    `LOCK TABLE ${q(companionTable, dialect)} IN SHARE ROW EXCLUSIVE MODE`,
    ...drops,
  ];
}

/**
 * The drops a plan with `holdLeavingDrops` left out: for each field leaving translation, its other
 * languages archived and its default language's value copied again, right before its column goes,
 * so a value written since the first copy is kept too. Both are safe to repeat.
 */
function heldLeavingColumnDrops(
  args: ReconcileCompanionArgs,
  companionTable: string
): string[] {
  if (!args.companionExists) return [];
  return removedCompanionColumns(args)
    .filter(c => c.leaving)
    .flatMap(({ field, column }) => [
      ...keepLeavingFieldValues(args, companionTable, field, column),
      dropCompanionColumn(args.dialect, companionTable, column),
    ]);
}

/**
 * The companion columns of the translated fields this change takes off the companion, and whether
 * each field stays as a shared one. A column an earlier apply already dropped, or moved its values
 * from and dropped, is left out.
 */
function removedCompanionColumns(
  args: ReconcileCompanionArgs
): { field: string; column: string; leaving: boolean }[] {
  const { dialect, builtBy } = args;
  const kept = new Set(args.newLocalized.map(f => f.name));
  const sharedAfter = new Set(args.sharedAfter ?? []);
  const live =
    args.liveCompanionColumns === undefined
      ? undefined
      : new Set(args.liveCompanionColumns);
  return args.oldLocalized
    .filter(f => !kept.has(f.name))
    .flatMap(f => {
      const col = fieldToLocalizedColumnSpec(f, dialect, builtBy);
      if (!col || live?.has(col.name) === false) return [];
      return [
        { field: f.name, column: col.name, leaving: sharedAfter.has(f.name) },
      ];
    });
}

function dropCompanionColumn(
  dialect: SupportedDialect,
  companionTable: string,
  column: string
): string {
  return `ALTER TABLE ${q(companionTable, dialect)} DROP COLUMN ${q(column, dialect)}`;
}

/**
 * Before a field that stays as a shared field loses its companion column: dropping the column
 * loses every language's value, so the field keeps its default language's value on main and the
 * others go to the archive first. `copyOnly` leaves the archive to the later step that drops it.
 */
function keepLeavingFieldValues(
  args: ReconcileCompanionArgs,
  companionTable: string,
  field: string,
  column: string,
  { copyOnly = false }: { copyOnly?: boolean } = {}
): string[] {
  if (args.defaultLocale === undefined) {
    throw NextlyError.internal({
      logContext: {
        reason:
          "a field leaving translation needs the default locale to keep its value",
        slug: args.slug,
        field,
      },
    });
  }
  return buildFieldLeavesTranslationStatements(
    {
      dialect: args.dialect,
      mainTable: args.tableName,
      companionTable,
      defaultLocale: args.defaultLocale,
      // What the entry's readers saw decides the shared value, and so what is archived.
      liveness: copyLiveness(args.languageOrder, args.companionHasStatus),
    },
    archiveOwnerOf(args.slug, args.kind),
    column,
    { archive: !copyOnly && args.sharedAfterArchived !== true }
  );
}

/** `_updated_at` on a companion that predates it, and its back-fill from version history. */
function companionUpdatedAtStatements(
  args: ReconcileCompanionArgs,
  companionTable: string
): string[] {
  const { slug, dialect } = args;
  const stmts: string[] = [];
  // Add `_updated_at` to a companion that predates it, and seed it from version history.
  //
  // Only acts when the caller told us what the live table has. `undefined` means "not
  // introspected", which is not the same as "absent" — emitting an unconditional ADD for a caller
  // that never looked would fail on every companion that already has the column.
  if (args.companionHasUpdatedAt === false) {
    stmts.push(
      `ALTER TABLE ${q(companionTable, dialect)} ADD COLUMN ${companionUpdatedAtDdl(dialect)}`
    );
  }
  // 🔴 The back-fill is emitted whenever a version scope is known, NOT only alongside the ADD —
  // and separating the two is the whole point.
  //
  // Pairing them made the column's PRESENCE stand for the back-fill having run, and those are
  // different facts. If the ADD commits and the UPDATE does not, every later run introspects the
  // column, concludes the companion is in step, and never seeds it: existing rows stay unknown
  // permanently and staleness silently never fires for that collection — the exact failure this
  // feature exists to remove, reintroduced by its own migration.
  //
  // No probe can rescue the paired form, which is why the answer is to re-issue rather than to
  // detect. After a SUCCESSFUL back-fill, every row whose locale had no durable history is still
  // NULL — so "are there NULLs?" cannot tell a back-fill that never ran from one that ran and
  // found nothing. There is no physical signal to read.
  //
  // Re-issuing is safe in every state because `WHERE _updated_at IS NULL` makes it monotonic: it
  // can only fill a value that is absent, never move one a real write has set. So the statement is
  // recovery when the first attempt failed, a no-op when it succeeded, and a late seed when
  // history has appeared since. The cost is one guarded UPDATE per localized entity per sync,
  // which is a command an operator runs, not a request path.
  if (args.companionHasUpdatedAt !== undefined) {
    stmts.push(
      ...buildUpdatedAtBackfill({
        companionTable,
        slug,
        dialect,
        versionScope: args.versionScope,
      })
    );
  }

  return stmts;
}

/** The per-locale `_status` column, when Draft/Published was toggled after the companion existed. */
function companionStatusStatements(
  args: ReconcileCompanionArgs,
  companionTable: string
): string[] {
  const { tableName, dialect, status } = args;
  const stmts: string[] = [];
  // Reconcile the per-locale `_status` column when Draft/Published was toggled AFTER the
  // companion already existed (the create branch above already bakes it in per `status`). Only
  // acts when the caller supplied the companion's current status-column state.
  if (args.companionHasStatus !== undefined) {
    if (status && !args.companionHasStatus) {
      stmts.push(
        `ALTER TABLE ${q(companionTable, dialect)} ADD COLUMN ${q("_status", dialect)} VARCHAR(20) NOT NULL DEFAULT 'draft'`
      );
      // The ADD COLUMN seeds EVERY existing companion row at 'draft', including
      // the default-locale row — but the default locale's status IS the main
      // row's, which may already be 'published'. Back-fill it from main so a
      // later default-locale publish is a real draft→published transition (and
      // fires its webhook) rather than a no-op against a wrongly-draft companion.
      // Only the default-locale row: other locales are genuinely per-locale and
      // correctly start at 'draft'. The subquery targets a different table (main)
      // than the one updated, so it is valid on Postgres, MySQL and SQLite.
      const fromEntry =
        `UPDATE ${q(companionTable, dialect)} SET ${q("_status", dialect)} = ` +
        `(SELECT ${q("status", dialect)} FROM ${q(tableName, dialect)} ` +
        `WHERE ${q(tableName, dialect)}.${q("id", dialect)} = ${q(companionTable, dialect)}.${q("_parent", dialect)})`;
      if (args.statusFromEntryInEveryLanguage === true) {
        // Every language was live with the entry until now, so each takes its state.
        stmts.push(fromEntry);
      } else if (args.defaultLocale !== undefined) {
        const literalLocale = args.defaultLocale.replace(/'/g, "''");
        stmts.push(
          fromEntry +
            ` WHERE ${q(companionTable, dialect)}.${q("_locale", dialect)} = '${literalLocale}'`
        );
      }
    } else if (!status && args.companionHasStatus) {
      stmts.push(
        `ALTER TABLE ${q(companionTable, dialect)} DROP COLUMN ${q("_status", dialect)}`
      );
    }
  }
  return stmts;
}

/** Which localization transition a reconcile is performing. */
export interface CompanionTransitionArgs {
  /**
   * The main table's indexes as the database has them (`readTableIndexes`), where the caller read
   * them: turning translation on drops each moved column, and an index standing on one alone goes
   * first, while one standing on it with other columns refuses the change before anything runs
   * (`LocalizationUpOptions.mainIndexes`).
   */
  mainIndexes?: LocalizationUpOptions["mainIndexes"];
  slug: string;
  /** Which kind of entity `slug` names, recorded with the archive rows this change writes. */
  kind: I18nTransitionKind;
  tableName: string;
  dialect: SupportedDialect;
  /**
   * Which builder made the main table. A companion column mirrors the main table's, so it is
   * described as whatever built that one.
   */
  builtBy: ColumnOrigin;
  /** Default locale — the language seeded onto/restored from the companion. */
  defaultLocale: string;
  /** See `ReconcileCompanionArgs.languageOrder`. */
  languageOrder?: readonly string[];
  /** Desired Draft/Published state (companion `_status`). */
  status: boolean;
  /** Localization state BEFORE this save (persisted). */
  wasLocalized: boolean;
  /** Localization state AFTER this save (requested). */
  isLocalized: boolean;
  /** All user fields BEFORE this save (used to pick the localized set for a disable). */
  oldFields: CompanionFieldLike[];
  /** All user fields AFTER this save (used to pick the localized set for enable/field-change). */
  newFields: CompanionFieldLike[];
  /** Whether the companion `<tableName>_locales` table currently exists. */
  companionExists: boolean;
  /**
   * Localized columns the MAIN table still physically carries.
   *
   * Only the disable direction reads it. Unattended provisioning may seed a companion without
   * dropping the columns it copied from, so a later disable can meet a main table that still has
   * them: re-adding one fails, and skipping the restore because it is present reverts content to
   * whatever it held before the entity was localized.
   *
   * Omitted means "none of them", which is the shape a transition produced by an explicit toggle
   * or a migration file leaves behind.
   */
  existingMainColumns?: readonly string[];
  /**
   * Whether the entity had Draft/Published BEFORE this change.
   *
   * A history fact, unlike {@link CompanionTransitionArgs.existingMainColumns}, which describes
   * only the database in front of you and is deliberately stripped from the migration artefact.
   * That distinction is what makes this the right signal for the disable restore: it is equally
   * true for a database that has only ever replayed migrations.
   *
   * It answers exactly what that restore needs — did main carry `status` and the companion
   * `_status` before this save. Deriving it from the DESIRED status instead would emit a copy from
   * a `_status` the old companion never had, into a `status` main has not been given yet, because a
   * disable deliberately runs the companion transition before the shared ALTER that adds it.
   *
   * REQUIRED rather than optional, and that is the point. An optional history signal is one a
   * caller can omit without noticing, and the copy it gates then silently stops happening for that
   * caller alone — which is exactly how this went wrong once already. `undefined` is not a
   * shorthand for "no status"; a caller that genuinely has none says `false`.
   */
  wasStatus: boolean;
  /** Whether the existing companion physically has `_status` (see ReconcileCompanionArgs). */
  companionHasStatus?: boolean;
  /** Seed every language's added `_status` from the entry (see ReconcileCompanionArgs). */
  statusFromEntryInEveryLanguage?: boolean;
  /** Companion columns this database already has for added translated fields (see ReconcileCompanionArgs). */
  presentOnCompanion?: readonly string[];
  /**
   * Return the archive writes of fields leaving translation in `beforeMain`, for a caller that runs
   * them before it alters the main table, rather than among the companion statements after it.
   * A migration file needs this: replayed on a database whose archive refuses the write, it must
   * stop before the main table gains a column, because a step that has run is not undone on a
   * dialect without transactional DDL.
   */
  archiveBeforeMain?: boolean;
  /**
   * Names of fields that join translation in this change, whose companion columns the caller has
   * already added and filled before the main table lost them
   * (`buildFieldsJoiningTranslationStatements`). Their ADD is not repeated here.
   */
  joinedBefore?: readonly string[];
  /**
   * A field renamed in this change, by field name. When it was translated before, its companion
   * column is renamed first, and the rest of the transition sees the old field under its new name:
   * still translated, every language moves with the column; made shared, it leaves translation as
   * a field that kept its name does, the other languages archived under the new name.
   */
  renamed?: FieldRename;
  /**
   * Every column THIS database's companion has, when `renamed` is set. An apply that renamed the
   * companion column and then stopped (MySQL commits each schema statement, and the registry write
   * comes last on every dialect) leaves the column under its new name while the registry still
   * records the old field, so the retry must not rename it again. Describes one database only: a
   * migration file is planned without it (`buildCompanionTransitionPlans`).
   */
  liveCompanionColumns?: readonly string[];
  /**
   * Each companion column as this database has it, by column. A column turning translation off
   * restores to the main table takes back what it carries (`carriedDefinition`): its type where
   * wider than the field's own, and its default. Describes one database only, like
   * `liveCompanionColumns`.
   */
  liveCompanionDefinitions?: Readonly<Record<string, ColumnSpec>>;
  /**
   * The companion's index names as this database has them, so a per-language unique index is
   * created only where missing and dropped only where present. Left out, they are planned from
   * the fields before the change, which is what a migration file, replayed elsewhere, must be.
   */
  liveCompanionIndexes?: readonly string[];
  /**
   * Those of `liveCompanionIndexes` that are not unique, so one under a per-language index's name
   * that holds nothing is replaced (`companionUniqueIndexChanges`).
   */
  liveCompanionNotUnique?: readonly string[];
  /**
   * For a caller that applies the Required and Unique settings of fields leaving translation
   * between the two steps: each such field's values are copied onto main in `statements`, and its
   * companion column, with its per-language unique index, is dropped only by `leavingDrops`. A
   * refused setting then leaves the field translated, every language and its index in place.
   */
  holdLeavingDrops?: boolean;
}

/**
 * A companion's live indexes as the transition takes them (`liveCompanionIndexes`,
 * `liveCompanionNotUnique`), from `readIndexes`.
 */
export function companionIndexFacts(
  indexes: ReadonlyMap<string, { unique: boolean }>
): Pick<
  CompanionTransitionArgs,
  "liveCompanionIndexes" | "liveCompanionNotUnique"
> {
  return {
    liveCompanionIndexes: [...indexes.keys()],
    liveCompanionNotUnique: [...indexes]
      .filter(([, index]) => !index.unique)
      .map(([name]) => name),
  };
}

/** The plan produced by {@link buildCompanionTransitionStatements}. */
export interface CompanionTransitionPlan {
  /** DDL/DML statements to run in order (no trailing `;`). */
  statements: string[];
  /** true when the plan writes to `nextly_i18n_archive` → the caller must ensure it exists first. */
  needsArchive: boolean;
  /** true when the companion table no longer exists afterwards (disable) → skip re-registration. */
  companionDropped: boolean;
  /**
   * Statements to run before the main table changes: the archive writes of fields leaving
   * translation, when `archiveBeforeMain` asked for them here. Empty otherwise.
   */
  beforeMain?: string[];
  /**
   * With `holdLeavingDrops`: the per-language unique indexes and companion columns of fields
   * leaving translation, each column's archive and final copy right before it, to run once their
   * settings hold. Undefined otherwise.
   */
  leavingDrops?: string[];
}

/**
 * The archive writes for the fields of one entity that stop being translated in this change: every
 * non-default language's value of each one's companion column (`fieldsLeavingTranslation`). Each
 * write is safe to repeat (see `buildFieldLeavesTranslationArchiveStatement`), so a caller that
 * makes them before altering anything can leave the later companion transition to make them again.
 */
export function buildLeavingFieldsArchiveStatements(args: {
  slug: string;
  kind: I18nTransitionKind;
  tableName: string;
  dialect: SupportedDialect;
  builtBy: ColumnOrigin;
  defaultLocale: string;
  /** See `ReconcileCompanionArgs.languageOrder`. */
  languageOrder?: readonly string[];
  /** Whether each language has its own publish state, which the ranking reads with the order. */
  companionHasStatus?: boolean;
  oldFields: readonly CompanionFieldLike[];
  newFields: readonly CompanionFieldLike[];
  /**
   * For a field renamed in the same change, given in `oldFields` under its new name: its column
   * under the new name, mapped to the companion column it has now, which the rows are read from.
   */
  renamedFrom?: ReadonlyMap<string, string>;
}): string[] {
  const leaving = new Set(
    fieldsLeavingTranslation(args.oldFields, args.newFields)
  );
  const companionTable = `${args.tableName}_locales`;
  return args.oldFields
    .filter(f => leaving.has(f.name))
    .flatMap(f => {
      const col = fieldToLocalizedColumnSpec(f, args.dialect, args.builtBy);
      return col
        ? [
            buildFieldLeavesTranslationArchiveStatement(
              {
                dialect: args.dialect,
                companionTable,
                defaultLocale: args.defaultLocale,
                // Every language but the one the copy takes the shared value from.
                liveness: copyLiveness(
                  args.languageOrder,
                  args.companionHasStatus
                ),
              },
              { slug: args.slug, kind: args.kind },
              args.renamedFrom?.get(col.name) ?? col.name,
              col.name
            ),
          ]
        : [];
    });
}

/**
 * i18n: decide the runtime companion statements for ANY localization change on an EXISTING
 * entity — the data-preserving counterpart of {@link buildCompanionReconcileStatements}, shared
 * by the collection/single/component Schema-Builder toggle paths (which have no `nextly migrate`
 * step, so the data move must run live).
 *
 *  - ENABLE (was off → on): seed the companion's default-locale rows from the existing main
 *    columns, then drop those columns from main (no data loss). A fresh localized entity whose
 *    main table never held the columns just CREATEs the companion.
 *  - DISABLE (was on → off): restore the default locale onto main, archive the other languages
 *    into `nextly_i18n_archive`, then drop the companion (recoverable via `nextly i18n:restore`).
 *  - FIELD CHANGE (stayed localized): ADD/DROP the changed localized columns and reconcile
 *    `_status`.
 *  - No transition (stayed non-localized): nothing.
 */
export function buildCompanionTransitionStatements(
  given: CompanionTransitionArgs
): CompanionTransitionPlan {
  // A group with no name is layout only: its fields are stored on the row as the entity's own, so
  // every walk below, and every helper given `args`, reads the fields a row holds.
  const args: CompanionTransitionArgs = {
    ...given,
    oldFields: fieldsStoredOnRow(given.oldFields),
    newFields: fieldsStoredOnRow(given.newFields),
  };
  const {
    slug,
    kind,
    tableName,
    dialect,
    builtBy,
    defaultLocale,
    status,
    wasLocalized,
    isLocalized,
    oldFields,
    newFields,
    companionExists,
  } = args;

  const none: CompanionTransitionPlan = {
    statements: [],
    needsArchive: false,
    companionDropped: false,
  };

  // ENABLE — relocate the existing main columns into a seeded companion.
  if (!wasLocalized && isLocalized) {
    const localizedNew = newFields.filter(f => isFieldLocalized(f, true));
    const overlays = newFields.filter(keepsOverlay);
    // A container already on the main table holds its text there: its default language's overlay
    // is seeded from it once the column is added, as `migrate:create` seeds one
    // (`buildOverlaySeedStatements`). Left empty, a first save in another language writes the
    // structure without its text, and the default language's text would be gone.
    const columnsBefore = new Set(
      oldFields
        .map(f => fieldToLocalizedColumnSpec(f, dialect, builtBy)?.name)
        .filter((n): n is string => typeof n === "string")
    );
    const overlaySeed = buildOverlaySeedStatements(
      {
        dialect,
        mainTable: tableName,
        companionTable: `${tableName}_locales`,
        defaultLocale,
      },
      overlays.flatMap(field => {
        const col = fieldToLocalizedColumnSpec(field, dialect, builtBy);
        return col && columnsBefore.has(col.name) ? [col.name] : [];
      }),
      { status: status === true }
    );
    const spec = deriveCompanionSpec({
      slug,
      kind,
      dbName: tableName,
      fields: localizedNew,
      dialect,
      defaultLocale,
      collectionLocalized: true,
      status,
      builtBy,
    });
    // No translatable columns yet, or a companion already there: the schema apply's move creates
    // it, filled with each entry's default-language row, before the push drops the main columns,
    // and a save that stopped part-way leaves one. Fall back to the plain reconcile, which CREATEs
    // an empty companion or adds what is missing, taking the columns the apply moved and the ones
    // already on the companion as done, so the values move once and are not added twice.
    if (!spec || companionExists) {
      return {
        statements: [
          ...buildCompanionReconcileStatements({
            slug,
            kind,
            tableName,
            builtBy,
            oldLocalized: [],
            newLocalized: [...localizedNew, ...overlays],
            dialect,
            status,
            companionExists,
            joinedBefore: args.joinedBefore,
            presentOnCompanion: args.presentOnCompanion,
            // What the companion holds already, so a column the save's own file made (an overlay
            // among them) is not added again.
            ...(args.liveCompanionColumns === undefined
              ? {}
              : { liveCompanionColumns: args.liveCompanionColumns }),
          }),
          ...overlaySeed,
        ],
        needsArchive: false,
        companionDropped: false,
      };
    }
    // `wasLocalized` is false here, so a physical column a pre-save field produced can only
    // live on the main table. Resolve the OLD fields through the same descriptor that built
    // `spec.columns` and keep the new localized columns whose physical column already exists:
    // a field named `subTitle` is stored as `sub_title`, a `component` field emits no column
    // at all, and a relationship stores under a different name, so matching raw field names
    // would seed from (and drop) columns main never had. A field added in this save has no
    // old column and gets a companion column only (`columnsBefore`, above).
    spec.columnsOnMain = spec.columns
      .map(c => c.name)
      .filter(n => columnsBefore.has(n));
    return {
      statements: [
        ...buildLocalizationUpStatements(
          spec,
          args.mainIndexes === undefined
            ? {}
            : { mainIndexes: args.mainIndexes }
        ),
        ...overlays.flatMap(field => {
          const col = fieldToLocalizedColumnSpec(field, dialect, builtBy);
          return col
            ? [
                `ALTER TABLE ${q(spec.companionTable, dialect)} ADD COLUMN ${q(col.name, dialect)} ${ddlType(col, dialect)}`,
              ]
            : [];
        }),
        ...overlaySeed,
        // The companion is new, so every unique translated field's index is created.
        ...uniqueIndexDelta({ ...args, liveCompanionIndexes: [] }).creates,
      ],
      needsArchive: false,
      companionDropped: false,
    };
  }

  // DISABLE — restore the default locale onto main, archive the rest, drop the companion.
  if (wasLocalized && !isLocalized) {
    // Nothing brings a container's overlay home, so its text in every language would go with the
    // companion: refused, as the save's own check before anything changed refuses it.
    if (companionExists) {
      const refusal = disableDroppingOverlays({
        slug,
        kind,
        oldFields,
        dialect,
        builtBy,
        ...(args.liveCompanionColumns === undefined
          ? {}
          : { liveCompanionColumns: args.liveCompanionColumns }),
      });
      if (refusal) throw refusal;
    }
    // Read from the fields a row holds, a group with no name's among them: its translated field
    // is stored on the row as the entity's own, so a disable restores it from the companion like
    // any top-level translated field. Without the walk the restore dropped it, and its value in
    // every language was lost.
    const localizedOld = fieldsStoredOnRow(oldFields).filter(f =>
      isFieldLocalized(f, true)
    );
    const spec = deriveCompanionSpec({
      slug,
      kind,
      dbName: tableName,
      fields: localizedOld,
      dialect,
      defaultLocale,
      collectionLocalized: true,
      status,
      builtBy,
    });
    // Nothing to restore (no companion, or the entity had no translatable columns).
    if (!spec || !companionExists) return none;
    // Each entry keeps the value its readers saw, as when one field stops being translated: the
    // copy and the archive both read this spec, so they choose the same row. Whether each language
    // had its own `_status` is the history fact `wasStatus` where the caller read no physical
    // shape, as a disable's callers don't: the companion of a translated Draft/Published entity
    // carries one.
    spec.liveness = copyLiveness(
      args.languageOrder,
      args.companionHasStatus ?? args.wasStatus
    );
    // A restored main column takes back what its companion column carries, by the rule turning
    // translation on gave the companion column its own (`carriedDefinition`).
    const definitions = args.liveCompanionDefinitions ?? {};
    spec.columns = spec.columns.map(c => {
      const carried = carriedDefinition(definitions[c.name], c, dialect);
      return carried ? { ...c, carried } : c;
    });
    return {
      statements: buildLocalizationDownStatements(spec, {
        existingMainColumns: args.existingMainColumns,
        // The PHYSICAL shape, not the desired one. `status` describes what the collection is being
        // saved as, and a save that disables localization and enables Draft/Published at once
        // would have this restore read a `_status` the old companion never had — and main receive
        // it before the shared ALTER that adds `status`, because a disable deliberately runs the
        // companion transition first. Both columns have to be there already.
        // The column has to be there BEFORE this save and still be there after.
        //
        // Before, because the copy reads the companion's `_status` and writes main's `status`, and
        // neither exists for an entity that did not have Draft/Published. `existingMainColumns`
        // cannot answer that: it is built from localized user fields, so it never contains
        // `status`, and it is cleared for the artefact so a migration file cannot depend on local
        // introspection.
        //
        // After, because turning Draft/Published off in the same save drops main's `status`, and
        // whether that ALTER lands before or after this plan differs by flow — the single schema
        // path runs it first, the collection path runs it second. Restoring into a column that is
        // being removed is pointless in both, and fatal in the one that removes it first.
        restoreStatus: args.wasStatus === true && status === true,
      }),
      needsArchive: true,
      companionDropped: true,
    };
  }

  // FIELD CHANGE while staying localized — ADD/DROP the changed localized columns + reconcile
  // `_status`.
  if (wasLocalized && isLocalized) {
    // A translated field renamed in this change keeps its column, renamed first; from there the
    // old field is seen under its new name, so the rest of the change is decided as for a field
    // that kept it.
    const rename = companionColumnRename(args);
    const before = rename?.oldFields ?? oldFields;
    // As the companion will be once this change's own RENAME has run.
    const liveColumns = rename?.live ?? args.liveCompanionColumns;
    // A container left keeping no text would lose its overlay, and every language's text in it:
    // refused, as the save's own check before anything changed refuses it.
    if (companionExists) {
      const leftBehind = overlaysLeftBehind({
        slug,
        kind,
        oldFields: before,
        newFields,
        dialect,
        builtBy,
        ...(liveColumns === undefined
          ? {}
          : { liveCompanionColumns: liveColumns }),
      });
      if (leftBehind) throw leftBehind;
    }
    const oldLocalized = companionFieldsOf(before);
    const newLocalized = companionFieldsOf(newFields);
    const sharedAfter = fieldsLeavingTranslation(before, newFields);
    const archiveFirst = args.archiveBeforeMain === true;
    // The rename runs before whatever reads the column under its new name: the archive writes,
    // when they go before the main table, else the companion's own statements.
    const renaming = rename?.statements ?? [];
    const beforeMain = archiveFirst
      ? [
          ...renaming,
          ...buildLeavingFieldsArchiveStatements({
            slug,
            kind,
            tableName,
            dialect,
            builtBy,
            defaultLocale,
            languageOrder: args.languageOrder,
            companionHasStatus: args.companionHasStatus,
            oldFields: before,
            newFields,
          }),
        ]
      : [];
    const hold = args.holdLeavingDrops === true;
    const held = hold
      ? heldLeavingIndexes(args, before, sharedAfter, liveColumns)
      : undefined;
    const indexes = uniqueIndexDelta(args, held?.names);
    const reconcile: ReconcileCompanionArgs = {
      slug,
      kind,
      tableName,
      builtBy,
      oldLocalized,
      newLocalized,
      dialect,
      status,
      companionExists,
      companionHasStatus: args.companionHasStatus,
      statusFromEntryInEveryLanguage: args.statusFromEntryInEveryLanguage,
      // Carry the default locale so a newly-added `_status` back-fills the
      // default-locale companion row from the main row's status, and a field leaving
      // translation keeps its default language's value.
      defaultLocale,
      // With the order, the value its readers saw (`copyLiveness`).
      languageOrder: args.languageOrder,
      sharedAfter,
      sharedAfterArchived: archiveFirst,
      joinedBefore: args.joinedBefore,
      presentOnCompanion: args.presentOnCompanion,
      liveCompanionColumns: liveColumns,
      holdLeavingDrops: hold,
    };
    return {
      beforeMain,
      statements: [
        // First, so no column an index uses is renamed or dropped under it.
        ...indexes.drops,
        ...(archiveFirst ? [] : renaming),
        ...buildCompanionReconcileStatements(reconcile),
        // Last, so every column they key on has been added or renamed by then.
        ...indexes.creates,
        ...(held?.creates ?? []),
      ],
      ...(held && {
        leavingDrops: lockedAgainstWrites(dialect, `${tableName}_locales`, [
          // Before the columns, which SQLite and MySQL refuse to drop under an index.
          ...held.drops,
          ...heldLeavingColumnDrops(reconcile, `${tableName}_locales`),
        ]),
      }),
      needsArchive: sharedAfter.length > 0,
      companionDropped: false,
    };
  }

  return none;
}

/**
 * The rename of a field translated before the change (`args.renamed`): its companion column's
 * RENAME (`companionRenameStatements`), and the old fields with it under its new name. Undefined
 * when there is no such rename, or when the field's storage changes too, which a rename cannot
 * carry since it keeps the type.
 */
/** What a translated field's companion RENAME is decided from. */
type CompanionRenameArgs = Pick<
  CompanionTransitionArgs,
  | "tableName"
  | "dialect"
  | "builtBy"
  | "oldFields"
  | "newFields"
  | "isLocalized"
  | "renamed"
  | "liveCompanionColumns"
>;

/**
 * The companion's RENAME for a translated field renamed in this change, on its own, for a caller
 * that runs it before the main table changes, so a RENAME the database refuses fails the save
 * while the registry still records the old field. Empty when there is no such rename, it moves
 * nothing, or this database already made it (`liveCompanionColumns`); the transition run later
 * then finds it made and does not repeat it.
 */
export function buildCompanionRenameStatements(
  args: CompanionRenameArgs
): string[] {
  return companionColumnRename(args)?.statements ?? [];
}

function companionColumnRename(args: CompanionRenameArgs):
  | {
      statements: string[];
      oldFields: CompanionFieldLike[];
      /** The companion's live columns once the RENAME has run, when they are known. */
      live?: string[];
    }
  | undefined {
  const { renamed, dialect, builtBy } = args;
  if (!renamed) return undefined;
  const from = args.oldFields.find(f => f.name === renamed.from);
  const to = args.newFields.find(f => f.name === renamed.to);
  if (!from || !to || !isFieldLocalized(from, true)) return undefined;
  const fromColumn = fieldToLocalizedColumnSpec(from, dialect, builtBy);
  const toColumn = fieldToLocalizedColumnSpec(to, dialect, builtBy);
  if (!fromColumn || !toColumn || storageDiffers(fromColumn, toColumn)) {
    return undefined;
  }
  const statements = companionRenameStatements(
    args,
    fromColumn.name,
    toColumn.name,
    { leaves: !isFieldLocalized(to, args.isLocalized) }
  );
  return {
    statements,
    oldFields: args.oldFields.map(f =>
      f === from ? { ...f, name: to.name } : f
    ),
    live: liveAfterRename(args.liveCompanionColumns, statements, {
      from: fromColumn.name,
      to: toColumn.name,
    }),
  };
}

/** The companion's live columns once `statements`, a RENAME or nothing, have run. */
function liveAfterRename(
  live: readonly string[] | undefined,
  statements: readonly string[],
  columns: { from: string; to: string }
): string[] | undefined {
  if (live === undefined || statements.length === 0) return live?.slice();
  return [...live.filter(c => c !== columns.from), columns.to];
}

/**
 * The companion's RENAME of `from` to `to`: none when the column keeps its name, and none when a
 * companion has the new column and not the old one, which an earlier apply renamed and then
 * stopped before the registry recorded it; renaming again would fail on the missing column. None
 * either when the field leaves translation and neither column is left: an earlier apply finished
 * moving its values and stopped before the registry recorded it. Any other state keeps the
 * RENAME, which fails loudly rather than leave the translations in a column no field owns.
 */
function companionRenameStatements(
  args: CompanionRenameArgs,
  from: string,
  to: string,
  { leaves }: { leaves: boolean }
): string[] {
  const known = args.liveCompanionColumns !== undefined;
  const live = new Set(args.liveCompanionColumns ?? []);
  const renamedBefore = live.has(to) && !live.has(from);
  const movedBefore = leaves && known && !live.has(to) && !live.has(from);
  if (from === to || renamedBefore || movedBefore) return [];
  const { dialect } = args;
  return [
    `ALTER TABLE ${q(`${args.tableName}_locales`, dialect)} RENAME COLUMN ${q(from, dialect)} TO ${q(to, dialect)}`,
  ];
}

/**
 * The transition as a replayable migration artefact, and — only when they differ — as the
 * statements this particular database needs.
 *
 * A migration file is replayed against databases that have only ever run migrations, so its
 * content must follow from history alone. `existingMainColumns` comes from introspecting the
 * database in front of you, and unattended provisioning retains the columns it copied into a
 * companion, so a development database can sit in a shape no sequence of migrations produces.
 * Baking that in emits a disable which skips re-adding columns the target database dropped, and
 * the restore then addresses columns that are not there.
 *
 * Both plans come from one call site so the artefact cannot accidentally be built from local
 * introspection. `local` is omitted when the two agree — every case but a disable meeting retained
 * columns, or a re-save meeting companion columns a refused save left — so a caller holding one
 * plan cannot pick the wrong one.
 */
export function buildCompanionTransitionPlans(
  args: CompanionTransitionArgs & {
    /** What THIS database carries. Never reaches the artefact. */
    existingMainColumns?: readonly string[];
  }
): { artefact: CompanionTransitionPlan; local?: CompanionTransitionPlan } {
  const artefact = buildCompanionTransitionStatements({
    ...args,
    existingMainColumns: undefined,
    presentOnCompanion: undefined,
    liveCompanionColumns: undefined,
    liveCompanionIndexes: undefined,
    liveCompanionNotUnique: undefined,
  });
  if (
    !args.existingMainColumns?.length &&
    !args.presentOnCompanion?.length &&
    !args.liveCompanionColumns?.length &&
    args.liveCompanionIndexes === undefined
  ) {
    return { artefact };
  }

  const local = buildCompanionTransitionStatements(args);
  const same =
    local.statements.length === artefact.statements.length &&
    local.statements.every((s, i) => s === artefact.statements[i]) &&
    (local.beforeMain ?? []).join("\n") ===
      (artefact.beforeMain ?? []).join("\n");
  return same ? { artefact } : { artefact, local };
}

/**
 * The per-language unique indexes a change adds and drops on the companion
 * (`companionUniqueIndexChanges`): wanted for the translated fields marked unique after it,
 * against the indexes the companion has, or, with none read, the ones the fields before the change
 * gave it. Those are read off the fields as they were, before any rename, since an index keeps the
 * name it was created under. The indexes named in `held` are left for `leavingDrops`.
 */
function uniqueIndexDelta(
  args: CompanionTransitionArgs,
  held: ReadonlySet<string> = new Set()
): ReturnType<typeof companionUniqueIndexChanges> {
  const { dialect, builtBy } = args;
  const companionTable = `${args.tableName}_locales`;
  const translatedColumns = translatedColumnNames({
    fields: [...args.oldFields, ...args.newFields],
    entityLocalized: true,
    dialect,
    builtBy,
  });
  return companionUniqueIndexChanges({
    dialect,
    companionTable,
    wanted: uniqueTranslatedColumns({
      fields: args.newFields,
      entityLocalized: args.isLocalized,
      dialect,
      builtBy,
    }),
    translatedColumns,
    liveIndexNames: new Set(
      [...liveUniqueIndexNames(args)].filter(name => !held.has(name))
    ),
    liveNotUnique: new Set(args.liveCompanionNotUnique ?? []),
  });
}

/** The companion's index names as read, or, with none read, the ones the old fields gave it. */
function liveUniqueIndexNames(args: CompanionTransitionArgs): Set<string> {
  const companionTable = `${args.tableName}_locales`;
  return new Set(
    args.liveCompanionIndexes ??
      uniqueTranslatedColumns({
        fields: args.oldFields,
        entityLocalized: args.wasLocalized,
        dialect: args.dialect,
        builtBy: args.builtBy,
      }).map(c => companionUniqueIndexName(companionTable, c.column))
  );
}

/**
 * With `holdLeavingDrops`: the per-language unique index of each Unique field leaving translation,
 * on the column the field is in once this change's RENAME has run, kept until `leavingDrops`. A
 * field renamed in the change loses the index on its old column before the RENAME, which MySQL
 * refuses under a functional index, so `creates` keys one on the renamed column; `drops` removes
 * it with the column. `liveColumns` leaves out a column an earlier apply already dropped.
 */
function heldLeavingIndexes(
  args: CompanionTransitionArgs,
  before: readonly CompanionFieldLike[],
  sharedAfter: readonly string[],
  liveColumns: readonly string[] | undefined
): { names: Set<string>; creates: string[]; drops: string[] } {
  const { dialect, builtBy } = args;
  const companionTable = `${args.tableName}_locales`;
  const leaving = new Set(sharedAfter);
  const live = liveColumns === undefined ? undefined : new Set(liveColumns);
  const columns = uniqueTranslatedColumns({
    fields: before.filter(f => leaving.has(f.name)),
    entityLocalized: args.wasLocalized,
    dialect,
    builtBy,
  }).filter(c => live?.has(c.column) !== false);
  const names = new Set(
    columns.map(c => companionUniqueIndexName(companionTable, c.column))
  );
  return {
    names,
    creates: companionUniqueIndexChanges({
      dialect,
      companionTable,
      wanted: columns,
      translatedColumns: [],
      liveIndexNames: liveUniqueIndexNames(args),
    }).creates,
    drops: companionUniqueIndexChanges({
      dialect,
      companionTable,
      wanted: [],
      translatedColumns: columns.map(c => c.column),
      liveIndexNames: names,
    }).drops,
  };
}
