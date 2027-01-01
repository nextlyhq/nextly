/**
 * Which collection or Single each table a run deletes from belongs to, so a
 * data-loss consent naming an entity's main table covers the rest of it.
 *
 * An entity's main table is the one its registry row names. It also owns its
 * translation table and its junction tables (`collectionOwnTables`, the one
 * answer every delete path asks), and a consent naming the main table covers
 * every deletion in each of them, as naming the table itself would. A table
 * belongs to an entity only because its registry row says so: a name that
 * merely looks like a translation or junction table owns nothing, and neither
 * does a table two entities claim, or one that is another entity's main table.
 * Each of those must be named itself.
 *
 * A plugin's entities and Nextly's own are left out: a plugin's are retired by
 * its uninstall, never by an app migration, so a consent here never reaches
 * them through an owner.
 *
 * @module domains/schema/migrate/entity-coverage
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { sql } from "drizzle-orm";

import { STORAGE_FORMAT } from "../../../schemas/storage-format";
import { MIGRATION_TARGET } from "../../field-groups/migration/target";
import { chooseRegistryTable } from "../../field-groups/storage/resolve-storage-names";
import { querySqlRows } from "../pipeline/classifier/count-helpers";
import { introspectTableNames } from "../pipeline/diff/introspect-live";
import { collectionOwnTables } from "../services/field-column-descriptor";
import { readIdentifierCaseRules } from "../utils/read-identifier-case";
import {
  identifierCaseRules,
  indexCatalog,
  resolveCatalogName,
  type CatalogIndex,
  type IdentifierCase,
} from "../utils/resolve-catalog-name";

import type { Deletion, EntityRef } from "./data-loss-consent";

/** A collection or Single a consent can name, by its main table, with every table it owns. */
export interface CoveredEntity extends EntityRef {
  /** Its main table, the one its registry row names. */
  table: string;
  /** Every table it owns, its main table first (`collectionOwnTables`). */
  tables: readonly string[];
  /**
   * Set for an entity no consent reaches through its owner (a plugin's, or
   * Nextly's own). It is kept only so that its main table is no other
   * entity's: it owns no other table, and its main table names nothing else.
   */
  excluded?: true;
}

/** The registry sources whose entities an app migration retires: the app's code and the Schema Builder. */
const COVERED_SOURCES: ReadonlySet<string> = new Set(["code", "ui", "builder"]);

/**
 * The entity a registry row describes. One a consent never reaches through
 * its owner (a plugin's, or Nextly's own) is `excluded`, with its main table
 * alone. Its fields may be stored as text; fields that cannot be read name no
 * junction table, so the entity owns less, never a guessed table.
 */
export function coveredEntity(row: {
  kind: EntityRef["kind"];
  slug: string;
  tableName: string;
  fields?: unknown;
  source?: unknown;
}): CoveredEntity {
  if (typeof row.source === "string" && !COVERED_SOURCES.has(row.source)) {
    return {
      kind: row.kind,
      slug: row.slug,
      table: row.tableName,
      tables: [row.tableName],
      excluded: true,
    };
  }
  return {
    kind: row.kind,
    slug: row.slug,
    table: row.tableName,
    // A field group keeps its many-to-many lists on its own row, in no junction table: it owns
    // its table and its translations table alone.
    tables:
      row.kind === "fieldGroup"
        ? [row.tableName, `${row.tableName}_locales`]
        : collectionOwnTables(row.tableName, fieldsOf(row.fields)),
  };
}

/** A registry row's fields as a list, parsed when stored as text; none when unreadable. */
function fieldsOf(raw: unknown): { name?: string }[] {
  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      return [];
    }
  }
  return Array.isArray(value)
    ? value.filter(
        (field): field is { name?: string } =>
          typeof field === "object" && field !== null
      )
    : [];
}

/** Whose each table is: the entity it is the main table of, and the entity owning it otherwise. */
export interface EntityOwners {
  /** The entity whose main table `table` is. */
  mainOf(table: string): CoveredEntity | undefined;
  /** The one entity owning `table` other than as its main table. */
  ownerOf(table: string): CoveredEntity | undefined;
}

/**
 * Whose each of `entities`' tables is, by its physical name, under the
 * server's rule for comparing table names (`identifierCase`, from
 * `identifierCaseRules`): an exact spelling always, and one differing only in
 * case only where the server folds it, through the catalog's own lookup
 * (`resolveCatalogName`). On a server that keeps case (PostgreSQL, MySQL with
 * `lower_case_table_names=0`) a table differing only in case is another table,
 * owned by nobody. Without a rule, names are compared exactly, which can only
 * refuse more. A table more than one entity claims, or one that is any
 * entity's main table, an excluded one's included, has no owner besides
 * itself; and a main table more than one entity names, or an excluded
 * entity's, is no entity's.
 */
export function entityOwners(
  entities: readonly CoveredEntity[],
  options: { identifierCase?: IdentifierCase } = {}
): EntityOwners {
  const keyOf = tableKey(entities, options.identifierCase ?? "preserve");
  const mains = soleMains(entities, keyOf);
  // Every main table, an excluded entity's too, is no other entity's to own.
  const mainKeys = new Set(entities.map(entity => keyOf(entity.table)));
  const claims = new Map<string, CoveredEntity[]>();
  for (const entity of entities) {
    // Each table once per entity: a field declared twice names its junction twice.
    const owned = new Set(entity.tables.slice(1).map(keyOf));
    for (const key of owned) {
      if (mainKeys.has(key)) continue;
      claims.set(key, [...(claims.get(key) ?? []), entity]);
    }
  }
  return {
    mainOf: table => mains.get(keyOf(table)),
    ownerOf: table => {
      const claimed = claims.get(keyOf(table));
      return claimed?.length === 1 ? claimed[0] : undefined;
    },
  };
}

/**
 * Each main table one entity alone names, to that entity. A main table more
 * than one registry row names belongs to none of them, so a drop of it is
 * covered only where it is named, and lists no entity's shared rows on
 * another's behalf; nor does an excluded entity's, which no consent reaches
 * through its owner.
 */
function soleMains(
  entities: readonly CoveredEntity[],
  keyOf: (table: string) => string
): Map<string, CoveredEntity> {
  const named = new Map<string, CoveredEntity[]>();
  for (const entity of entities) {
    const key = keyOf(entity.table);
    named.set(key, [...(named.get(key) ?? []), entity]);
  }
  const mains = new Map<string, CoveredEntity>();
  for (const [key, [only, ...others]] of named) {
    if (others.length === 0 && only.excluded !== true) mains.set(key, only);
  }
  return mains;
}

/**
 * The one spelling each name of `entities`' tables is known by: the name itself
 * where the server keeps case, and where it folds, the first of the entities'
 * spellings that folds to the same name, resolved as the catalog resolves it.
 * A name none of them folds to is its own key, so it matches nothing.
 */
function tableKey(
  entities: readonly CoveredEntity[],
  identifierCase: IdentifierCase
): (table: string) => string {
  return tableKeyAmong(
    entities.flatMap(entity => entity.tables),
    identifierCase
  );
}

/** {@link tableKey} for `names` however they were come by: the one rule two table names meet by. */
export function tableKeyAmong(
  names: readonly string[],
  identifierCase: IdentifierCase
): (table: string) => string {
  if (identifierCase === "preserve") return table => table;
  const catalog = indexCatalog(names, identifierCase);
  // Resolved by the fold alone, so two spellings of one table among `names` share a key.
  const byFold: CatalogIndex = { ...catalog, exact: new Set() };
  return table => resolveCatalogName(byFold, table) ?? table;
}

/**
 * How a server compares table names, for `entityOwners`: read from the server
 * where its configuration decides (MySQL's `lower_case_table_names`), and
 * compared exactly when it cannot be read, which can only refuse more.
 */
export async function tableIdentifierCase(
  db: unknown,
  dialect: SupportedDialect
): Promise<IdentifierCase> {
  try {
    return (
      await readIdentifierCaseRules({
        dialect,
        getDrizzle: <T>() => db as T,
      })
    ).tables;
  } catch {
    return "preserve";
  }
}

/**
 * `deletions` with the owner set on each deletion in a table an entity owns
 * besides its main table: dropping it, dropping one of its columns, or
 * removing its rows. An owner already set is kept.
 */
export function withOwners(
  deletions: readonly Deletion[],
  owners: EntityOwners
): Deletion[] {
  return deletions.map(deletion => {
    if (deletion.kind === "unnamed" || deletion.owner !== undefined) {
      return deletion;
    }
    const owner = owners.ownerOf(deletion.table);
    return owner === undefined ? deletion : { ...deletion, owner: owner.table };
  });
}

/** One registry's rows, as far as the coverage reads them. */
interface RegistryRow {
  slug: unknown;
  table_name: unknown;
  fields: unknown;
  source: unknown;
}

const REGISTRIES = [
  { kind: "collection", table: "dynamic_collections" },
  { kind: "single", table: "dynamic_singles" },
  // A database holds the field-group registry under one of two names, as its storage migration
  // left it.
  { kind: "fieldGroup", table: STORAGE_FORMAT.registryTable },
  { kind: "fieldGroup", table: MIGRATION_TARGET.registryTable },
] as const;

/**
 * The registries a database holds that are read for its entities. A database may hold the
 * field-group registry under both names, as a stopped storage migration leaves it: only the one
 * every reader of it uses (`chooseRegistryTable`) is read, so a field group is never read twice and
 * made to dispute its own table. `present` holds the names lower-cased.
 */
function registriesToRead(
  present: ReadonlySet<string>,
  dialect: SupportedDialect
): (typeof REGISTRIES)[number][] {
  const fieldGroupRegistry = chooseRegistryTable(
    [...present],
    // Lower-cased, so compared folded on every server.
    dialect === "mysql"
      ? identifierCaseRules({ dialect, lowerCaseTableNames: 1 })
      : identifierCaseRules({ dialect })
  ).name;
  return REGISTRIES.filter(
    registry =>
      present.has(registry.table) &&
      (registry.kind !== "fieldGroup" || registry.table === fieldGroupRegistry)
  );
}

/** One registry row, by its kind, as far as the readers below read it. */
export interface RegistryEntityRow {
  kind: EntityRef["kind"];
  slug: string;
  tableName: string;
  fields: unknown;
  /** Who the row is recorded for: `code`, `ui`, `builder` or `plugin:<name>`. */
  source: unknown;
}

/**
 * Every row the database's registries hold, read on the run's own connection, with its kind. An
 * absent registry adds no row. `undefined` where a registry that is there cannot be read: from the
 * others alone, a reader could take an entity for absent that the unread registry records.
 */
export async function readRegistryEntityRows(
  db: unknown,
  dialect: SupportedDialect
): Promise<RegistryEntityRow[] | undefined> {
  let present: Set<string>;
  try {
    present = new Set(
      (
        await introspectTableNames(
          db,
          dialect,
          REGISTRIES.map(r => r.table)
        )
      ).map(name => name.toLowerCase())
    );
  } catch {
    return undefined;
  }
  const out: RegistryEntityRow[] = [];
  for (const registry of registriesToRead(present, dialect)) {
    let rows: RegistryRow[];
    try {
      rows = await querySqlRows<RegistryRow>(
        db,
        dialect,
        sql`SELECT ${sql.identifier("slug")}, ${sql.identifier("table_name")}, ${sql.identifier("fields")}, ${sql.identifier("source")} FROM ${sql.identifier(registry.table)}`
      );
    } catch {
      return undefined;
    }
    for (const row of rows) {
      if (typeof row.slug !== "string" || typeof row.table_name !== "string") {
        continue;
      }
      out.push({
        kind: registry.kind,
        slug: row.slug,
        tableName: row.table_name,
        fields: row.fields,
        source: row.source,
      });
    }
  }
  return out;
}

/**
 * The collections and Singles the database's registries record, read on the
 * run's own connection (`readRegistryEntityRows`). An absent registry adds no
 * entity. A registry that is there but cannot be read makes the read cover no
 * entity at all: from the other registry alone, an entity could claim a table
 * the unread one's entity would have disputed. Every table is then covered
 * only where it is named.
 */
export async function readCoveredEntities(
  db: unknown,
  dialect: SupportedDialect
): Promise<CoveredEntity[]> {
  const rows = await readRegistryEntityRows(db, dialect);
  return (rows ?? []).map(row =>
    coveredEntity({
      kind: row.kind,
      slug: row.slug,
      tableName: row.tableName,
      fields: row.fields,
      source: row.source,
    })
  );
}
