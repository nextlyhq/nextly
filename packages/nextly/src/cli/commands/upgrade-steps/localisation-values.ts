/**
 * Storing every entity's translatable values per language: each entity whose main table still
 * holds translatable columns has them moved into its per-language table, each document's values
 * becoming its default language's row, and the columns dropped from the main table.
 *
 * Every installation keeps its translatable values per language once upgraded, a site with one
 * language included; before the upgrade only a translated entity did. The move is the one the
 * Schema Builder makes when an entity becomes translated (`buildCompanionTransitionStatements`),
 * so a value moves exactly as a translation switched on moves it. Which entities have values to
 * move is the boot's own answer (`valuesKeptOnMain`): the upgrade moves exactly what the boot
 * refuses to serve.
 *
 * @module cli/commands/upgrade-steps/localisation-values
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { sql } from "drizzle-orm";

import { buildFieldsJoiningTranslationStatements } from "../../../domains/i18n/migration/field-joins-translation";
import { fieldToLocalizedColumnSpec } from "../../../domains/i18n/migration/field-to-column-spec";
import { indexDropsBeforeColumns } from "../../../domains/i18n/migration/generate-up";
import { applyCompanionTransition } from "../../../domains/i18n/migration/held-leaving-drops";
import {
  buildCompanionTransitionStatements,
  type CompanionFieldLike,
} from "../../../domains/i18n/migration/reconcile-companion";
import { inOneSqliteTransaction } from "../../../domains/i18n/migration/sqlite-transaction";
import { resolveTransitionStore } from "../../../domains/i18n/migration/transition-recorder";
import {
  clearI18nSeedPending,
  readI18nSeededFromMain,
  readI18nSeedPending,
  readI18nTransitionState,
  recordI18nSeedPending,
} from "../../../domains/i18n/migration/transition-state";
import {
  valuesKeptOnMain,
  type LaidOutEntity,
} from "../../../domains/i18n/per-language-storage-layout";
import { liveCompanionShape } from "../../../domains/i18n/runtime/companion-io";
import { runStatement } from "../../../domains/schema/pipeline/_internal/run-statement";
import { introspectLiveColumns } from "../../../domains/schema/pipeline/diff/introspect-live";
import { readTableIndexes } from "../../../domains/schema/pipeline/live-table-facts";
import { fieldsStoredOnRow } from "../../../domains/schema/services/field-column-descriptor";
import { NextlyError } from "../../../errors/nextly-error";
import {
  NOTHING_CHANGED,
  type UpgradeReport,
  type UpgradeStepContext,
} from "../upgrade-step";

import { builtByOf, siteEntities, siteLanguages } from "./localisation-site";

/** An entity with translatable values still on its main table, and what the move does with them. */
interface ToMove {
  entity: LaidOutEntity;
  onMain: string[];
  /**
   * `copy`: no translations table yet, or a copy into it recorded as begun and not finished, so the
   * values move into it. `drop`: the copy across was recorded as finished, so the main table's
   * columns are leftovers nothing reads, and go. `join`: the translations table is there and has
   * no column for them (a field an earlier release kept shared, as one inside a group with no name
   * was), so the main table holds their only copy: each document's value becomes its default
   * language's, in a column added for it, and the main column goes.
   */
  how: "copy" | "drop" | "join";
}

/**
 * Each entity with translatable values still on its main table, and how they move. An entity whose
 * translations table is already there is moved only where its transition record says the copy
 * finished; with any other record (none, an unfinished copy, a disable the table outlived) nothing
 * says which copy is current, and the upgrade refuses, naming the one-time recovery.
 */
async function entitiesToMove(context: UpgradeStepContext): Promise<ToMove[]> {
  const adapter = context.adapter as unknown as DrizzleAdapter;
  const found = await valuesKeptOnMain(adapter, await siteEntities(context));
  const toMove: ToMove[] = [];
  const unresolved: string[] = [];
  let store: TransitionStore | undefined;
  const storeOf = async () => (store ??= await resolveTransitionStore(adapter));
  for (const { entity, onMain } of found) {
    const { moves, open } = await movesOfEntity(
      adapter,
      storeOf,
      entity,
      onMain
    );
    toMove.push(...moves);
    if (open.length > 0) {
      unresolved.push(
        `the ${entity.kind} "${entity.slug}" (${open.join(", ")})`
      );
    }
  }
  // Each moved column leaves the main table, and an index standing on one with other columns would
  // break with it, so that is refused here, in the count, before anything changes
  // (`indexDropsBeforeColumns`). One standing on the column alone is dropped with it.
  for (const { entity, onMain } of toMove) {
    indexDropsBeforeColumns(
      {
        dialect: adapter.dialect,
        mainTable: entity.tableName,
        collection: entity.slug,
      },
      onMain,
      await mainIndexesOf(adapter, entity.tableName)
    );
  }
  if (unresolved.length > 0) {
    throw new NextlyError({
      code: "NEXTLY_UPGRADE_LOCALISATION_UNRESOLVED",
      publicMessage:
        `The translatable values of ${unresolved.join("; ")} are both on the main table and in ` +
        `its translations table, and nothing records which is current. Run ` +
        `\`nextly migrate --repair-localization\` once. ${NOTHING_CHANGED}`,
      logContext: { entities: unresolved },
    });
  }
  return toMove;
}

/** Where transitions are recorded, read once for a count. */
type TransitionStore = Awaited<ReturnType<typeof resolveTransitionStore>>;

/**
 * How one entity's translatable columns still on its main table move, and the ones nothing
 * records which copy of is current (`open`), which the count refuses.
 */
async function movesOfEntity(
  adapter: DrizzleAdapter,
  storeOf: () => Promise<TransitionStore>,
  entity: LaidOutEntity,
  onMain: string[]
): Promise<{ moves: ToMove[]; open: string[] }> {
  const companion = await companionColumnsOf(adapter, entity.tableName);
  if (companion === undefined) {
    return { moves: [{ entity, onMain, how: "copy" }], open: [] };
  }
  const store = await storeOf();
  const kind = transitionKindOf(entity);
  const recorded = await readI18nTransitionState(store, kind, entity.slug);
  // A copy recorded as begun and stopped before it finished: the run finishes it.
  if (recorded.status === "enabling") {
    return { moves: [{ entity, onMain, how: "copy" }], open: [] };
  }
  // A column the translations table lacks has no other copy to weigh against: it joins. So does
  // one a join added and recorded as owed its copy (`joinValues`), which a run that stopped
  // before the copy leaves in both tables: an older record of the entity's transition says
  // nothing of it.
  const owed = await owedColumnsOf(store, kind, entity.slug);
  const joins = (c: string) =>
    !companion.has(c.toLowerCase()) || owed.has(c.toLowerCase());
  const joining = onMain.filter(joins);
  const moves: ToMove[] =
    joining.length > 0 ? [{ entity, onMain: joining, how: "join" }] : [];
  const held = onMain.filter(c => !joins(c));
  if (held.length === 0) return { moves, open: [] };
  // Both tables hold it: current in the translations table where its copy is recorded, as a
  // finished transition, or as a copy made while the main column stood (`seededFromMain`).
  const copied = new Set(
    recorded.status === "seeded"
      ? held
      : await readI18nSeededFromMain(store, kind, entity.slug)
  );
  const settled = held.filter(c => copied.has(c));
  if (settled.length > 0) moves.push({ entity, onMain: settled, how: "drop" });
  return { moves, open: held.filter(c => !copied.has(c)) };
}

/** The columns a join recorded as owed their copy and not yet seeded, lower-cased. */
async function owedColumnsOf(
  store: TransitionStore,
  kind: ReturnType<typeof transitionKindOf>,
  slug: string
): Promise<Set<string>> {
  const pending = await readI18nSeedPending(store, kind, slug);
  return new Set(
    pending !== undefined && pending.seeded !== true
      ? pending.columns.map(c => c.toLowerCase())
      : []
  );
}

/** The translations table's columns, lower-cased, or undefined where it is not there. */
async function companionColumnsOf(
  adapter: DrizzleAdapter,
  tableName: string
): Promise<Set<string> | undefined> {
  const companion = `${tableName}_locales`;
  if (!(await adapter.tableExists(companion))) return undefined;
  const { tables } = await introspectLiveColumns(
    adapter.getDrizzle(),
    adapter.dialect,
    [companion]
  );
  return new Set(
    (
      tables.find(t => t.name.toLowerCase() === companion.toLowerCase())
        ?.columns ?? []
    ).map(c => c.name.toLowerCase())
  );
}

/** The main table's indexes, which a moved column's drop takes with it or is refused by. */
function mainIndexesOf(adapter: DrizzleAdapter, tableName: string) {
  return readTableIndexes(adapter.getDrizzle(), adapter.dialect, tableName);
}

/** How many entities have translatable values to move. */
export async function entitiesWithValuesToMove(
  context: UpgradeStepContext
): Promise<number> {
  return (await entitiesToMove(context)).length;
}

/** The kind a transition names an entity by. */
function transitionKindOf(
  entity: LaidOutEntity
): "collection" | "single" | "fieldGroup" {
  return entity.kind === "component" ? "fieldGroup" : entity.kind;
}

/** Move each entity's translatable values into its per-language table; how many entities moved. */
export async function moveValuesPerLanguage(
  context: UpgradeStepContext
): Promise<number> {
  const adapter = context.adapter as unknown as DrizzleAdapter;
  const languages = await siteLanguages(context);
  const found = await entitiesToMove(context);
  for (const item of found) {
    // Each entity's move as one on SQLite (`inOneSqliteTransaction`): a drop SQLite refuses part-way
    // leaves its columns and its translations table as they were.
    await inOneSqliteTransaction(adapter, () =>
      moveEntityValues(adapter, languages, item)
    );
  }
  return found.length;
}

/** One entity's move: its copy into the translations table, or the drop of what the copy left. */
async function moveEntityValues(
  adapter: DrizzleAdapter,
  languages: Awaited<ReturnType<typeof siteLanguages>>,
  { entity, onMain, how }: ToMove
): Promise<void> {
  if (how === "join") {
    // Recorded as owed before the column goes in, and cleared once the main column is gone: on
    // PostgreSQL and MySQL nothing rolls back a column added before a failed copy, and the record
    // is what tells the next run the copy is still owed (`entitiesToMove`).
    const store = await resolveTransitionStore(adapter);
    const kind = transitionKindOf(entity);
    await recordI18nSeedPending(
      store,
      kind,
      entity.slug,
      onMain,
      languages.defaultLocale
    );
    await joinValues(adapter, languages, entity, onMain);
    await dropFromMain(adapter, entity, onMain);
    await clearI18nSeedPending(store, kind, entity.slug, onMain);
    return;
  }
  if (how === "drop") {
    // The copy finished: the values are read from the translations table, so the main table's
    // columns only stand in the way of a single layout.
    await dropFromMain(adapter, entity, onMain);
    return;
  }
  const fields = entity.fields as CompanionFieldLike[];
  const builtBy = builtByOf(entity);
  const companionExists = await adapter.tableExists(
    `${entity.tableName}_locales`
  );
  const plan = buildCompanionTransitionStatements({
    // The moved columns leave the main table, their own indexes first.
    mainIndexes: await mainIndexesOf(adapter, entity.tableName),
    builtBy,
    slug: entity.slug,
    kind: transitionKindOf(entity),
    tableName: entity.tableName,
    dialect: adapter.dialect,
    defaultLocale: languages.defaultLocale,
    languageOrder: languages.codes,
    // A translated entity keeps a status per language where it is Draft/Published; one that is
    // not translated publishes as one document, its status on its main row alone.
    status: entity.localized === true && entity.status === true,
    wasStatus: false,
    wasLocalized: false,
    isLocalized: true,
    oldFields: fields,
    newFields: fields,
    companionExists,
    // What this database holds now, so a run that stopped part-way is finished, not repeated.
    ...(await liveCompanionShape(adapter, {
      tableName: entity.tableName,
      oldFields: fields,
      newFields: fields,
      builtBy,
      companionExists,
    })),
  });
  await applyCompanionTransition({
    adapter,
    plan,
    kind: transitionKindOf(entity),
    slug: entity.slug,
    tableName: entity.tableName,
  });
}

/**
 * The main table's `columns` dropped, each index standing on one of them alone first, since
 * SQLite refuses to drop a column an index names.
 */
async function dropFromMain(
  adapter: DrizzleAdapter,
  entity: LaidOutEntity,
  columns: readonly string[]
): Promise<void> {
  for (const statement of indexDropsBeforeColumns(
    {
      dialect: adapter.dialect,
      mainTable: entity.tableName,
      collection: entity.slug,
    },
    columns,
    await mainIndexesOf(adapter, entity.tableName)
  )) {
    await runStatement(
      adapter.getDrizzle(),
      adapter.dialect,
      sql.raw(statement)
    );
  }
  for (const column of columns) {
    await runStatement(
      adapter.getDrizzle(),
      adapter.dialect,
      sql`ALTER TABLE ${sql.identifier(entity.tableName)} DROP COLUMN ${sql.identifier(column)}`
    );
  }
}

/**
 * The `columns` of fields joining translation copied into the translations table, which has no
 * column for them yet: each added, as the main table carries it, and each document's value made
 * its default language's, in a row made for a document that has none. The Schema Builder moves a
 * field joining translation the same way (`buildFieldsJoiningTranslationStatements`). A row made
 * for a document takes its publishing state where both tables keep one.
 */
async function joinValues(
  adapter: DrizzleAdapter,
  languages: Awaited<ReturnType<typeof siteLanguages>>,
  entity: LaidOutEntity,
  columns: readonly string[]
): Promise<void> {
  const builtBy = builtByOf(entity);
  const onRow = fieldsStoredOnRow(entity.fields as CompanionFieldLike[]);
  const moving = new Set(columns.map(c => c.toLowerCase()));
  const joining = new Set(
    onRow.flatMap(f => {
      const column = fieldToLocalizedColumnSpec(f, adapter.dialect, builtBy);
      return column && moving.has(column.name.toLowerCase()) ? [f.name] : [];
    })
  );
  const companionTable = `${entity.tableName}_locales`;
  const { tables } = await introspectLiveColumns(
    adapter.getDrizzle(),
    adapter.dialect,
    [entity.tableName, companionTable]
  );
  const columnsOf = (table: string) =>
    tables.find(t => t.name.toLowerCase() === table.toLowerCase())?.columns ??
    [];
  const main = columnsOf(entity.tableName);
  const companion = new Set(columnsOf(companionTable).map(c => c.name));
  const status =
    main.some(c => c.name === "status") && companion.has("_status");
  const plan = buildFieldsJoiningTranslationStatements({
    slug: entity.slug,
    tableName: entity.tableName,
    dialect: adapter.dialect,
    builtBy,
    defaultLocale: languages.defaultLocale,
    // As the main table holds them now: the joining ones shared there.
    oldFields: onRow.map(f =>
      joining.has(f.name) ? { ...f, localized: false } : f
    ),
    newFields: onRow,
    status,
    companionStatus: status,
    companionExists: true,
    companionColumns: companion,
    liveMain: main,
  });
  for (const statement of plan.statements) {
    await runStatement(
      adapter.getDrizzle(),
      adapter.dialect,
      sql.raw(statement)
    );
  }
}

/** What the dry run lists of the move: each entity, and the columns that move. */
export async function valuesMoveReport(
  context: UpgradeStepContext
): Promise<UpgradeReport> {
  const { defaultLocale } = await siteLanguages(context);
  return {
    move: (await entitiesToMove(context)).map(({ entity, onMain, how }) =>
      how === "drop"
        ? `the ${entity.kind} "${entity.slug}": ${onMain.join(", ")} left on its main table after its values were copied across, removed`
        : `the ${entity.kind} "${entity.slug}": ${onMain.join(", ")} to its per-language table, as each document's "${defaultLocale}" values`
    ),
    conflicts: [],
    check: [],
  };
}
