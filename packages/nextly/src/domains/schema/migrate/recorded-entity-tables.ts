/**
 * The table each entity a snapshot records is kept in, as the snapshot names it. An entity's record
 * is its declaration alone (`entity-settings.ts`), which names a table only where its author chose
 * one.
 *
 * @module domains/schema/migrate/recorded-entity-tables
 */
import { fieldGroupTableNames } from "../../field-groups/services/field-group-storage-names";
import { resolveSingleTableName } from "../../singles/services/resolve-single-table-name";
import type {
  EntitySettingsRecord,
  RecordedEntitySettings,
  SettingsObject,
} from "../migrate-create/entity-settings";
import { resolveCollectionTableName } from "../utils/resolve-table-name";

/** An entity's declaration, with its table. */
export interface RecordedEntityTable {
  /** Its kind and slug, which say it is the same one under another table name. */
  entity: string;
  /** Its table among the ones asked about; undefined where it is none of them. */
  table: string | undefined;
  settings: SettingsObject;
}

/** Each of `entities`, with the one of `tables` it is kept in; none where none are recorded. */
export function recordedTablesOfEntities(
  entities: EntitySettingsRecord | undefined,
  tables: ReadonlySet<string>
): RecordedEntityTable[] {
  const named = (
    kind: string,
    recorded: Readonly<Record<string, RecordedEntitySettings>> | undefined,
    namesOf: (slug: string, dbName: string | undefined) => readonly string[]
  ) =>
    Object.entries(recorded ?? {}).flatMap(([slug, entry]) => {
      // A snapshot edited by hand may hold an entry that declares nothing.
      const settings = (entry as Partial<RecordedEntitySettings> | null)
        ?.settings;
      if (settings === undefined) return [];
      const { dbName } = settings;
      const names = namesOf(
        slug,
        typeof dbName === "string" ? dbName : undefined
      );
      return [
        {
          entity: `${kind} ${slug}`,
          table: names.find(name => tables.has(name)),
          settings,
        },
      ];
    });
  return [
    ...named("collection", entities?.collections, (slug, dbName) => [
      resolveCollectionTableName(slug, dbName),
    ]),
    ...named("single", entities?.singles, (slug, dbName) => [
      resolveSingleTableName({ slug, ...(dbName ? { dbName } : {}) }),
    ]),
    ...named("fieldGroup", entities?.fieldGroups, (slug, dbName) => [
      ...(dbName === undefined ? [] : [dbName]),
      ...fieldGroupTableNames(slug),
    ]),
  ];
}
