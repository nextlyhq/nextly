/**
 * DynamicCollectionSchemaService
 *
 * Handles SQL generation for dynamic collections:
 * - SQL migration generation (CREATE TABLE, ALTER TABLE, DROP TABLE)
 * - Junction table generation for many-to-many relationships
 * - Type mapping between field types and SQL types
 *
 * Drizzle `.ts` schema-code generation was removed: nothing imports the
 * generated files (the runtime builds its Drizzle table from
 * dynamic_collections metadata via generateRuntimeSchema), so they were
 * orphan output. Singles and components never generated them.
 *
 * Supports multiple database dialects: postgresql, mysql, sqlite
 *
 * @example
 * ```typescript
 * const schemaService = new DynamicCollectionSchemaService(validationService, 'sqlite');
 * const sql = schemaService.generateMigrationSQL('dc_posts', fields);
 * ```
 */

import type { FieldDefinition } from "@nextly/schemas/dynamic-collections";

import { NextlyError } from "../../../errors/nextly-error";
import {
  validateNumberDecimalDimensionsShared,
  type BaseValidationError,
} from "../../../shared/base-validator";
import { env } from "../../../shared/lib/env";
import { storageTypeToken } from "../../../shared/lib/plugin-storage";
import { consoleLogger } from "../../../shared/types";
import { getTableName } from "../../collections/services/collection-utils";
import { fieldGroupSlugList } from "../../field-groups/storage/field-group-field-type";
import {
  fieldGroupRowMoves,
  fieldGroupRenamePairs,
  removedAndAddedFields as renameCandidates,
} from "../../field-groups/storage/field-group-rename";
import {
  isFieldLocalized,
  resolveLocalizedFieldNames,
} from "../../i18n/classify-fields";
import {
  answeredRename,
  declinedRename,
} from "../../schema/field-rename-answers";
import {
  builderColumnIsUnique,
  isListMarkedUnique,
} from "../../schema/field-rules";
import type {
  ForeignKeySpec,
  ReferentialAction,
} from "../../schema/pipeline/diff/types";
import { builderDropColumnSql } from "../../schema/pipeline/sql-templates/common-statements";
import { columnIndexSql } from "../../schema/pipeline/sql-templates/create-index";
import {
  addForeignKeySql,
  changeForeignKeyActionStatements,
  dropForeignKeySql,
  generateSQL,
} from "../../schema/pipeline/sql-templates/index";
import {
  fieldProducesColumn,
  junctionLinkColumnsOf,
  junctionTableNameBetween,
  junctionTableNameFor,
  junctionTablesOf,
  usesJunctionTable,
  asDraftRowColumnField,
  asSingleRowColumnField,
  fieldsStoredOnRow,
  getColumnDescriptor,
  getSystemColumnDescriptors,
  relationshipStoresJson,
  relationStorageShape,
  renderSystemColumnSql,
  toSnakeCase,
} from "../../schema/services/field-column-descriptor";
import {
  columnTypeIsIndexable,
  foreignKeyNameForColumns,
  indexNameForColumn,
  uniqueIndexNameForColumn,
  uniquenessCanBeAnIndex,
  refuseUniqueOnList,
  uniquenessNotEnforceableError,
} from "../../schema/services/index-name";
import {
  relationshipKeyTarget,
  sameRelationTarget,
} from "../../schema/services/relationship-key-target";
import type { SqliteTypeChange } from "../../schema/services/sqlite-nullability-rebuild";
import {
  backfillDefaultForType,
  backfillValueForType,
  storedDateValue,
} from "../../schema/utils/backfill-default";
import { quoteExpressionSqlDefault } from "../../schema/utils/sql-literal";

import type { CollectionTables } from "./collection-tables";
// The drop file's name and first line, spelled where the old-Builder reading
// checks a file against them too.
import { dropFileHeader, dropFileLabel } from "./drop-file-name";
import { DynamicCollectionValidationService } from "./dynamic-collection-validation-service";
import {
  STATED_TEXT_TYPES,
  statedDefaultFits,
  statedMoment,
} from "./stated-default";

/** A field-group field renamed with no column of its own: its instances move with it. */
type AssociationRename = { from: FieldDefinition; to: FieldDefinition };

/**
 * Field types this service stores in a JSON array column (see its column-type
 * map), so their NOT NULL backfill is `[]` rather than the text empty.
 */
const COLLECTION_JSON_ARRAY_TYPES: ReadonlySet<string> = new Set(["chips"]);

export type SupportedDialect = "postgresql" | "mysql" | "sqlite";

/** A many-to-many junction, by the names of everything it is made of. */
export interface JunctionShape {
  table: string;
  sourceCollection: string;
  targetCollection: string;
  sourceTable: string;
  targetTable: string;
  sourceColumn: string;
  targetColumn: string;
  fkSource: string;
  fkTarget: string;
  uqPair: string;
  idxSource: string;
  idxTarget: string;
  onDelete: string;
  onUpdate: string;
}

/** A junction table as one side of a save sees it: its shape, and every field naming it. */
interface JunctionTable {
  shape: JunctionShape;
  fields: FieldDefinition[];
}

/**
 * Whether two junction shapes have the same columns and references — whether
 * a table built for one serves the other. The referential actions are not
 * part of it: rebuilding a table to change them would throw its links away.
 */
function sameJunctionColumns(a: JunctionShape, b: JunctionShape): boolean {
  return (
    a.sourceTable === b.sourceTable &&
    a.targetTable === b.targetTable &&
    a.sourceColumn === b.sourceColumn &&
    a.targetColumn === b.targetColumn
  );
}

/**
 * The one rename a save holds among `pairs`, or null when it holds none. A save that renames more
 * than one of something whose data moves with the rename is refused: a wrong pairing migrates the
 * wrong rows, so the author renames one per save, and the refusal names both sides so they can see
 * what to split.
 */
function onlyRename(
  pairs: Array<{ from: FieldDefinition; to: FieldDefinition }>,
  args: {
    code: string;
    /** Plural, for the count: "field groups". */
    what: string;
    /** What each rename moves: "the group's existing rows to the new field name". */
    moves: string;
    /** Singular, for the instruction: "field group". */
    one: string;
  }
): { from: FieldDefinition; to: FieldDefinition } | null {
  if (pairs.length <= 1) return pairs[0] ?? null;
  const oldOnly = [...new Set(pairs.map(p => p.from))];
  const newOnly = [...new Set(pairs.map(p => p.to))];
  throw NextlyError.validation({
    errors: [
      {
        path: "fields",
        code: args.code,
        message:
          `This save renames ${oldOnly.length} ${args.what} at once ` +
          `(removed: ${oldOnly.map(f => `"${f.name}"`).join(", ")}; ` +
          `added: ${newOnly.map(f => `"${f.name}"`).join(", ")}). ` +
          `Each rename moves ${args.moves}, and with more than one in ` +
          `flight the pairing cannot be known reliably. Rename one ` +
          `${args.one} per save.`,
      },
    ],
    logContext: {
      removed: oldOnly.map(f => f.name),
      added: newOnly.map(f => f.name),
    },
  });
}

/**
 * The statements one relationship's referential-action edit needs, and where
 * they belong relative to the column work in the same save.
 *
 * Placement travels WITH the statements because only the code that resolved
 * the actions knows which side is safe, and a caller that had to re-derive
 * that would be answering the same question a second time.
 */
interface ReferentialActionChange {
  statements: string[];
  /**
   * True when the key must be installed AFTER the columns move — the case
   * where it becomes `SET NULL` and the column is still `NOT NULL` until the
   * column work relaxes it.
   */
  emitAfterColumnWork: boolean;
}

/** Nothing to do: shared so the several early exits cannot allocate differently. */
const NO_REFERENTIAL_ACTION_CHANGE: ReferentialActionChange = {
  statements: [],
  emitAfterColumnWork: false,
};

// Whether a Builder field's column is unique: the browser-safe field rules'
// answer, which the Builder's move rule asks too. Re-exported for this
// module's callers; used here as before.
export { builderColumnIsUnique };

/**
 * Field types whose value is a structured object or array, stored in the
 * dialect's JSON type as the descriptor names it. See `newColumnType`.
 */
const STRUCTURED_JSON_TYPES: ReadonlySet<string> = new Set([
  "repeater",
  "group",
]);

export class DynamicCollectionSchemaService {
  private validationService: DynamicCollectionValidationService;
  private dialect: SupportedDialect;

  constructor(
    validationService?: DynamicCollectionValidationService,
    dialect?: SupportedDialect
  ) {
    this.validationService =
      validationService || new DynamicCollectionValidationService();
    this.dialect = dialect || env.DB_DIALECT || "postgresql";
  }

  /**
   * Quote identifier based on dialect
   */
  private quoteIdentifier(name: string): string {
    if (this.dialect === "mysql") {
      return `\`${name}\``;
    }
    return `"${name}"`;
  }

  /**
   * The column type for a declared `slug`, taken from the canonical
   * descriptor rather than this class's own type map.
   *
   * Every generated table gets a UNIQUE index on `slug`, and MySQL cannot
   * index a TEXT column without a prefix length. The canonical descriptor
   * already renders a text field as `varchar(255)` on MySQL, which is exactly
   * what the runtime Drizzle table and the schema diff use for this column;
   * this class's map renders it as `text`. The DDL therefore failed on the
   * CREATE INDEX and left the table uncreated, and any table that did exist
   * disagreed with the schema every later diff compared it against.
   *
   * Scoped to `slug` because that is the column this class indexes on
   * creation. The two mappings still disagree elsewhere — see the note on
   * `mapFieldTypeToSQL`.
   */
  /**
   * The type for a column this migration is about to CREATE.
   *
   * Read from the canonical descriptor — the same answer the runtime Drizzle table selects through
   * and the schema diff compares against — so a column is born as the type the rest of the system
   * already believes it has. `mapFieldTypeToSQL` stays as the fallback for a field the descriptor
   * declines to describe.
   *
   * Scoped to columns that do not exist yet, and that scope is the whole safety argument. Asking
   * the descriptor about an EXISTING column would restate it under a mapping it was not built with,
   * which on MySQL is a narrowing `MODIFY` that truncates stored values for an edit that touched
   * nothing but a flag. The paths that alter a live column therefore do not call this, and say so
   * where they render their own type.
   *
   * This generalises `canonicalSlugType`, which reached for the descriptor for exactly one column
   * because MySQL cannot index an unbounded `TEXT`. The same disagreement was present for every
   * other column; only `slug` failed loudly enough to get fixed.
   */
  private newColumnType(field: FieldDefinition): string {
    const legacy = this.mapFieldTypeToSQL(
      field.type,
      field.length,
      field.options,
      field.validation,
      field
    );
    const described = getColumnDescriptor(field, this.dialect, "collection");
    if (described === undefined || described === null) return legacy;

    // 🔴 The descriptor disagrees in two different ways, and only one of them is this change's to
    // take. A SPELLING or PRECISION disagreement — `int4` for `integer`, `float8` for
    // `decimal(10,2)`, `varchar(120)` for unbounded `text` — leaves the column holding the same
    // shape of value, so adopting it is safe on its own.
    //
    // A STORAGE-CLASS disagreement does not. The descriptor stores a `hasMany` field and a
    // repeater or group as a JSON array where this generator emits a scalar, and the column type
    // is not the only thing that has to move with it: the index loop decides whether a column can
    // be indexed from the legacy rendering, the relationship block attaches a scalar foreign key,
    // the CHECK builder emits `>= min` against the column, and `requiredColumnBackfill` derives a
    // scalar default from the declared type. Changing the type alone would leave four consumers
    // describing a column that no longer exists — a `CREATE INDEX` on a JSON column that MySQL
    // rejects after the table DDL has committed, a foreign key from an array to a scalar id, a
    // JSONB-versus-integer comparison PostgreSQL cannot resolve, and `json NOT NULL DEFAULT 0`.
    //
    // So the storage class is held and the disagreement stays recorded in the conformance matrix.
    // Converging it is a change that has to move those consumers in the same commit.
    //
    // A repeater or group is converged. None of the four consumers above reaches it: it is never a
    // relationship, so it gets no foreign key; it carries no min or max, so no CHECK; its required
    // backfill is already a JSON object or array literal; and an index over it is judged from the
    // type created here, which `columnTypeIsIndexable` refuses for MySQL's JSON. Held as text, a
    // Builder table disagreed with the schema every diff compares it against, so `db:sync` offered
    // to convert each one it met.
    //
    // A relationship stored as a list (`hasMany`, or several target collections) is converged too,
    // with its consumers moved in the same place: it gets no foreign key
    // (`relationshipForeignKey`), no JOIN index (`columnIsIndexed`), no CHECK, and an empty list
    // as its required backfill (`getDefaultValueForType`). Held scalar with a key, it refused every
    // list the runtime wrote into it.
    if (
      described.kind === "json" &&
      legacy !== described.dialectType &&
      !STRUCTURED_JSON_TYPES.has(field.type) &&
      !relationshipStoresJson(field)
    ) {
      return legacy;
    }
    return described.dialectType;
  }

  private canonicalSlugType(field: FieldDefinition): string | null {
    if (toSnakeCase(field.name) !== "slug") return null;
    // Asked as the builder this service IS. The descriptor bounds a slug column for every builder,
    // because the index needs a column MySQL can index and that is a property of the column rather
    // than of whoever created the table — so naming the real builder here is both honest and safe.
    // The rule lives there and not here so the paths that ADD a slug column to an existing table
    // reach it too; encoded only at this creator, a repaired table disagreed with a fresh one.
    return (
      getColumnDescriptor(field, this.dialect, "collection")?.dialectType ??
      null
    );
  }

  /**
   * Whether a field kept its name but moved between storage classes.
   *
   * A junction-backed field has no column on this row and a row-backed one has no junction table,
   * so changing between them is not a modification of anything: it is a removal from one storage
   * and an addition to the other. Read as a modification instead, it produced an ALTER COLUMN
   * against a name the table never had.
   *
   * Column production is the same kind of move: a plain type edited into a field group keeps its
   * name but leaves the parent row, so the old column must be dropped, and the reverse must ADD
   * one. Comparing only junction usage judged neither transition a storage-class change — the
   * plain type's column stayed behind as a ghost the next sync then offered to remove, and the
   * reverse was treated as a modification of a column that did not exist.
   */
  /**
   * Refuse a save that makes a column required while the rows say it cannot be.
   *
   * The live answer or nothing: `columnsContainingNull` undefined means the
   * caller did not look, and this leaves the tightening exactly as it behaved
   * before anything was measured rather than guessing in either direction.
   *
   * @throws NextlyError (validation, `REQUIRED_COLUMN_HAS_NULLS`)
   */
  private refuseTighteningOverNulls(
    newFields: FieldDefinition[],
    previousDefinitionOf: (
      field: FieldDefinition
    ) => FieldDefinition | undefined,
    options?: {
      columnsContainingNull?: ReadonlySet<string>;
      columnsAbsentFromTable?: ReadonlySet<string>;
      tableHasRows?: boolean;
    }
  ): void {
    const holdingNull = options?.columnsContainingNull;
    // A column the live table does not have YET is the third state, and it is
    // not the safe one. Its `ADD` is queued; applying it over a table that
    // already has rows creates it holding NULL in every one of them, so a
    // tightening in the same deployment adds the column in one migration and
    // fails on the next. Over an EMPTY table there is nothing to violate, so
    // `tableHasRows` is what separates the two.
    const pendingOverRows =
      options?.tableHasRows === true
        ? options.columnsAbsentFromTable
        : undefined;
    if (holdingNull === undefined && pendingOverRows === undefined) return;
    for (const field of newFields) {
      if (field.required !== true) continue;
      if (!fieldProducesColumn(field)) continue;
      // The save's own pairing, asked of the one resolver every pass uses.
      const previous = previousDefinitionOf(field);
      if (!previous || previous.required === true) continue;
      // Keyed on the column as the LIVE table has it, which is the name before
      // this save: the nulls were counted against that column, and the rename
      // has not happened yet when they were.
      const column = toSnakeCase(previous.name);
      const holdsNull = holdingNull?.has(column) === true;
      // Refused whatever the definition says about a default, and that is
      // deliberate rather than unexamined.
      //
      // A queued ADD that emits a DEFAULT does backfill every existing row, so
      // some of these refusals reject a save that would have worked. The
      // definition cannot tell you which: `previous.default` is the CURRENT
      // registry state, not what the queued ADD wrote. A field added with no
      // default and given one by a later save carries that default here while
      // the queued `ADD COLUMN` has none — a default-only edit emits no DDL at
      // all, because `isFieldModified` does not compare defaults. Answering it
      // properly means replaying the queued artefacts, which this generator
      // deliberately does not do (see `readTableFacts`).
      //
      // So this fails CLOSED. A precondition that misses PERMITS the thing it
      // exists to stop — here a `SET NOT NULL` that fails mid-deployment with
      // earlier MySQL DDL already committed — while a false positive only asks
      // the author to deploy in two steps, which is the same remedy the
      // message already gives and which works either way.
      const notYetApplied = pendingOverRows?.has(column) === true;
      if (!holdsNull && !notYetApplied) continue;
      // Two causes, two remedies: fill the empty entries in, or deploy the
      // migration that adds the column before the one that tightens it. One
      // message for both would name the wrong fix half the time.
      throw NextlyError.validation({
        errors: [
          {
            path: `fields.${field.name}`,
            code: holdsNull
              ? "REQUIRED_COLUMN_HAS_NULLS"
              : "REQUIRED_COLUMN_NOT_YET_APPLIED",
            message: holdsNull
              ? `"${field.name}" cannot be made required while entries still ` +
                `leave it empty. Give every entry a value for it first, or ` +
                `leave the field optional.`
              : `"${field.name}" cannot be made required in the same ` +
                `deployment that adds it, because this collection already has ` +
                `entries. Deploy the change that adds the field first — if it ` +
                `carries a default, that fills the existing entries in on its ` +
                `own; otherwise give them a value — then make it required.`,
          },
        ],
        logContext: {
          field: field.name,
          column,
          previous: previous.name,
          reason: holdsNull ? "holds-null" : "column-not-yet-applied",
        },
      });
    }
  }

  private storageClassChanged(
    previous: FieldDefinition,
    next: FieldDefinition
  ): boolean {
    return (
      fieldProducesColumn(previous) !== fieldProducesColumn(next) ||
      usesJunctionTable(previous) !== usesJunctionTable(next)
    );
  }

  /**
   * Whether the field's column is unique.
   *
   * A one-to-one relationship is unique by its cardinality, not by anything the author ticks, so
   * the flag alone does not decide it. Asked in one place because the answer has to be the same
   * whether the column arrives with its table or is added to one that already exists: a table
   * that gained its one-to-one by an edit was not enforcing the cardinality it declared.
   */
  private columnIsUnique(field: FieldDefinition): boolean {
    return builderColumnIsUnique(field);
  }

  /**
   * Each new field an ALTER may change the column of, with the definition it had: one that has a
   * parent column and was there before. Toggling `required` on a many-to-many emitted ALTER COLUMN
   * against a name the table does not have, and a storage move is handled by the add and remove
   * passes, so altering its column would target one the table doesn't have yet, or no longer has.
   */
  private *alterableFields(
    newFields: readonly FieldDefinition[],
    previousDefinitionOf: (
      field: FieldDefinition
    ) => FieldDefinition | undefined
  ): Generator<{ field: FieldDefinition; oldField: FieldDefinition }> {
    for (const field of newFields) {
      if (!fieldProducesColumn(field)) continue;
      const oldField = previousDefinitionOf(field);
      if (!oldField || this.storageClassChanged(oldField, field)) continue;
      yield { field, oldField };
    }
  }

  /**
   * The statement that makes a column unique, in the one spelling everything else expects.
   *
   * `uq_<table>_<column>` is what the desired schema declares for a unique field and what the
   * add-column path already emits, so a column that arrives with its table and the same column
   * added by a later edit now produce the same object. Asked in one place because the previous
   * arrangement — inline at create, named on add — made a table's physical shape depend on WHEN
   * the column appeared.
   *
   * MySQL is the exception on `IF NOT EXISTS`: it rejects the clause on CREATE INDEX rather than
   * ignoring it.
   *
   * `strict` drops the clause everywhere, for a field made unique on a column it already has. There
   * an index already holding the name is not this one, since the field had no unique index: `IF NOT
   * EXISTS` would skip the create and the field would be recorded unique without being enforced,
   * so the database must refuse instead.
   */
  private uniqueIndexSql(
    tableName: string,
    column: string,
    options?: { strict?: boolean }
  ): string {
    const name = this.quoteIdentifier(
      uniqueIndexNameForColumn(tableName, column)
    );
    const target = `${this.quoteIdentifier(tableName)}(${this.quoteIdentifier(column)})`;
    return this.dialect === "mysql" || options?.strict === true
      ? `CREATE UNIQUE INDEX ${name} ON ${target};`
      : `CREATE UNIQUE INDEX IF NOT EXISTS ${name} ON ${target};`;
  }

  /** The refusal for a unique field on a column type this dialect cannot key. */
  private uniquenessNotEnforceable(
    tableName: string,
    field: FieldDefinition
  ): NextlyError {
    return uniquenessNotEnforceableError(tableName, field, this.dialect);
  }

  /**
   * The index statements for kept fields whose `unique` flag changed.
   *
   * Turning it on creates the field's unique index; turning it off drops it. Recording the flag
   * without either would leave the registry claiming a uniqueness the table does not enforce, or
   * enforcing one it no longer claims.
   *
   * The migration file follows the field's history: the field had no unique index before it was
   * made unique, and had one before it was made not unique. Live indexes only choose the spelling
   * of the one being dropped, since older tables carry another name. That matters outside
   * development, where saves queue files without running them: a save that turns Unique off and
   * a later one that turns it back on must replay as a drop and then a create, whatever the table
   * shows while both are waiting.
   */
  /**
   * Refuses a list marked unique among a change's fields as declared, nested ones included: the
   * full list where the change's own lists are a localized collection's shared subset, so a
   * translated list is judged as one kept on the row is.
   */
  private refuseDeclaredUniqueLists(
    tableName: string,
    declaredNewFields: FieldDefinition[],
    options: { junctionFields?: { new: FieldDefinition[] } } | undefined
  ): void {
    refuseUniqueOnList(
      tableName,
      options?.junctionFields?.new ?? declaredNewFields,
      this.dialect
    );
  }

  private uniquenessToggleStatements(
    tableName: string,
    pairs: readonly { previous: FieldDefinition; field: FieldDefinition }[],
    options:
      | {
          uniqueColumns?: ReadonlyMap<string, string | null>;
          indexNames?: ReadonlySet<string>;
        }
      | undefined
  ): string[] {
    const statements: string[] = [];
    for (const { previous, field } of pairs) {
      // Unique by its mark or by a relationship being one-to-one, so a relationship becoming
      // one-to-one is made unique as a field marked unique is, and loses it when it stops.
      // A list an earlier release made unique counts as unique before, so the index it made goes
      // when the mark does (`uniqueIndexBefore`).
      const wasUnique =
        this.columnIsUnique(previous) || isListMarkedUnique(previous);
      const isUnique = this.columnIsUnique(field);
      if (wasUnique === isUnique || !fieldProducesColumn(field)) continue;
      const column = toSnakeCase(field.name);
      if (isUnique) {
        if (this.plannedUniqueIndexName(tableName, field) === null) {
          if (column === "slug") continue;
          throw this.uniquenessNotEnforceable(tableName, field);
        }
        statements.push(
          this.uniqueIndexSql(tableName, column, { strict: true })
        );
        continue;
      }
      // The index the table has: under one of the names the generator uses, or the one that
      // covers the column whatever it is called, which is what turning Unique on adopted. Both are
      // asked of the column the field had before this save: a field renamed in the same save
      // keeps its index under the old name, which a rename does not change.
      const before = toSnakeCase(previous.name);
      const live =
        this.uniqueIndexNameCandidates(tableName, before).find(
          name => options?.indexNames?.has(name) === true
        ) ??
        options?.uniqueColumns?.get(before) ??
        undefined;
      // A field this dialect could never key (and `slug`, whose index every table keeps) had no
      // index of its own to drop. Where the live table was read, it decides for a field unique by
      // being one-to-one alone: an earlier release made such a one-to-one without any unique index,
      // and SQLite's inline one has no name a statement can drop, so a generated name would drop
      // what is not there. A field marked Unique always had its index made under that name, which
      // a file still waiting to run may create, so its drop stays.
      if (
        live === undefined &&
        ((options?.uniqueColumns !== undefined && previous.unique !== true) ||
          this.uniqueIndexBefore(tableName, previous) === null)
      )
        continue;
      const present = live ?? uniqueIndexNameForColumn(tableName, before);
      if (this.dialect === "postgresql") {
        statements.push(
          `ALTER TABLE ${this.quoteIdentifier(tableName)} DROP CONSTRAINT IF EXISTS ${this.quoteIdentifier(present)};`
        );
      }
      statements.push(this.dropIndexSql(tableName, present));
    }
    return statements;
  }

  /**
   * The name of the unique index the field had before a change, as the generator made it, or null
   * when it had none of its own. A relation holding a list is never unique now, but an earlier
   * release made one marked unique so, under the generated name, on PostgreSQL and SQLite (MySQL
   * refused the create): that index is still there to drop once the mark goes.
   */
  private uniqueIndexBefore(
    tableName: string,
    previous: FieldDefinition
  ): string | null {
    if (!isListMarkedUnique(previous)) {
      return this.plannedUniqueIndexName(tableName, previous);
    }
    if (this.dialect === "mysql" || !fieldProducesColumn(previous)) return null;
    return uniqueIndexNameForColumn(tableName, toSnakeCase(previous.name));
  }

  /**
   * Whether this dialect can carry the uniqueness as a NAMED index on this column.
   *
   * Delegates to the shared rule rather than restating it. This class, the add-column path and the
   * desired schema all decide the same thing about the same column, and a copy here that agreed on
   * the day it was written would drift silently — both spellings look correct in isolation, and
   * the disagreement only shows up as a diff proposing an index the generator never writes.
   *
   * Bounding a MySQL text column would make it keyable, and is the right end state, but it belongs
   * in the shared column descriptor: bounding it HERE alone makes the created column disagree with
   * the type the desired schema derives, and the next reconciliation tries to convert it back —
   * which MySQL cannot do while a full-value unique index stands on it.
   */
  private uniquenessCanBeAnIndex(rendered: string): boolean {
    return uniquenessCanBeAnIndex(rendered, this.dialect);
  }

  /**
   * The name of the UNIQUE index the create path emits for this field, or null when it emits none.
   *
   * Asked by the emitter and by `plannedAttachments` alike, so a prediction of what a create
   * artefact installs cannot disagree with what it installs. When only the emitter knew, a create
   * that had not been deployed yet still added this index, while the edit that followed emitted a
   * bare `DROP COLUMN` — which SQLite refuses while any index still names the column.
   */
  private plannedUniqueIndexName(
    tableName: string,
    field: FieldDefinition
  ): string | null {
    if (!this.columnIsUnique(field) || !fieldProducesColumn(field)) return null;
    // `slug` already carries a UNIQUE index that every generated table gets
    // unconditionally, so a field declaring `unique: true` on it would be asking for a
    // second index over the same column. The desired schema keeps only the system one —
    // `dedupeIndexes` discards the field-specific duplicate as logically identical — so
    // emitting both makes a freshly created table disagree with its own snapshot, and
    // every write maintains two identical unique indexes until a reconcile drops one.
    if (toSnakeCase(field.name) === "slug") return null;
    // Judged on the type the create path EMITS, because that is what the index will stand on.
    // Asking the legacy renderer instead reports an unbounded MySQL `text` for a field the
    // descriptor bounds, so the named index is suppressed while the inline `UNIQUE` is skipped too
    // — the column being keyable is exactly what skips it — and the table is created enforcing no
    // uniqueness at all.
    //
    // The note on `uniquenessCanBeAnIndex` says bounding a MySQL text column belongs in the shared
    // descriptor rather than here, and that is still true: this READS the descriptor's answer
    // rather than bounding anything itself, so the created column and this prediction cannot
    // disagree.
    const rendered = this.newColumnType(field);
    if (!this.uniquenessCanBeAnIndex(rendered)) return null;
    return uniqueIndexNameForColumn(tableName, toSnakeCase(field.name));
  }

  /**
   * Whether the field's column is indexed.
   *
   * A relationship is indexed whether or not the author asked: it is joined on every read that
   * expands it, and PostgreSQL does not index a foreign key on its own. Everything else is
   * indexed only on request. Asked in one place for the same reason as `columnIsUnique` — a
   * column added to an existing table was reaching neither rule, so a relationship created with
   * its table was indexed and the identical field added by an edit was not.
   */
  private columnIsIndexed(field: FieldDefinition): boolean {
    if (!fieldProducesColumn(field)) return false;
    // A relationship holding a list is a JSON column, which a JOIN index cannot serve.
    if (field.type === "relationship") return !relationshipStoresJson(field);
    return field.index === true;
  }

  /**
   * What happens to this row when the row it points at is deleted.
   *
   * A required relationship cannot be nulled out: the column forbids it. MySQL says so when the
   * constraint is created — "Column cannot be NOT NULL: needed in a foreign key constraint SET
   * NULL" — and PostgreSQL accepts the pair and fails later, at the delete, which is worse. So a
   * required relationship restricts the delete instead, and an optional one nulls the reference.
   * That is the same rule Prisma applies, for the same reason: the action has to be one the
   * column can actually perform.
   */
  private relationOnDelete(field: FieldDefinition, refuse = true): string {
    const declared = field.options?.onDelete;
    if (declared === undefined) return field.required ? "restrict" : "set null";
    if (!refuse) return declared;

    // Declared, and still impossible: nulling a reference the column forbids cannot be done by
    // any database. MySQL refuses the constraint outright; PostgreSQL accepts it and fails
    // later, when a referenced row is deleted, which is worse because it ships. Refused rather
    // than quietly rewritten — the author asked for a specific behaviour on delete, and
    // substituting a different one silently is not an answer to that.
    //
    // Prisma treats the same pair as a schema error for the same reason.
    if (declared === "set null" && field.required) {
      throw NextlyError.validation({
        errors: [
          {
            path: `fields.${field.name}`,
            code: "REQUIRED_RELATION_CANNOT_SET_NULL",
            message:
              `"${field.name}" is required, so it cannot be emptied when the ${field.type} ` +
              `it points at is deleted. Choose "restrict" to prevent that deletion, ` +
              `"cascade" to delete this entry with it, or make the field optional.`,
          },
        ],
        logContext: { field: field.name, onDelete: declared },
      });
    }
    return declared;
  }

  /**
   * The foreign key a relationship field's column carries, or `null` for a
   * field that has none.
   *
   * One description for the two readers that need it: the CREATE this class
   * writes, and the desired schema the push pipeline builds for a Schema
   * Builder table, which creates the key when the relationship is added to an
   * existing table. A many-to-one, one-to-one or one-to-many with a target
   * stores the target's id in a column of its own, keyed to the target table's
   * `id`; a many-to-many lives in a junction table instead. The actions are
   * the ones `relationOnDelete` and `relationOnUpdate` resolve, spelled as the
   * diff spells them. With `refuse` (the default) the same impossible pairs
   * are refused; a caller only reading what an existing relationship already
   * is passes `false`, as `relationOnDelete` is read for a stored definition.
   * `targetTables` is the registry's table for each collection, so a key to a renamed target
   * references the table it kept (see {@link targetTableOf}).
   */
  relationshipForeignKey(
    tableName: string,
    field: FieldDefinition,
    refuse = true,
    targetTables?: CollectionTables
  ): ForeignKeySpec | null {
    // Which relationships carry a key, and the table it points at, are one shared answer
    // (`relationshipKeyTarget`): a list held as JSON, a many-to-many and a target with no table
    // get none, and a relationship naming its target by `relationTo` is keyed only for a Schema
    // Builder collection's own keys.
    const target = relationshipKeyTarget(field, targetTables);
    if (target === null) return null;
    const column = toSnakeCase(field.name);
    return {
      name: this.relationshipKeyName(tableName, column),
      columns: [column],
      referencesTable: target.table,
      referencesColumns: ["id"],
      // Through the SQL spelling and back, so an action the mapping does not
      // know falls back exactly as the rendered constraint does.
      onDelete: this.mapOnDeleteAction(
        this.relationOnDelete(field, refuse)
      ).toLowerCase() as ReferentialAction,
      onUpdate: this.mapOnUpdateAction(
        this.relationOnUpdate(field, refuse)
      ).toLowerCase() as ReferentialAction,
    };
  }

  /**
   * The name of the key this class gives a relationship's column, bounded as
   * every derived identifier is. `fk_<table>_<column>` unchanged while it
   * fits; past 63 characters it is shortened with a hash, where MySQL would
   * refuse it at 65 and PostgreSQL would cut it off at 64.
   */
  private relationshipKeyName(tableName: string, column: string): string {
    return foreignKeyNameForColumns(tableName, [column]);
  }

  /**
   * The table a relationship's target is stored in: the one the registry records for it, where
   * the caller read them, since a renamed collection keeps the table it was created under while
   * relationships name its new slug. Otherwise the table its slug spells, where every collection
   * not yet renamed is: a hyphen in its address is an underscore in the table.
   */
  private targetTableOf(
    target: string,
    targetTables?: CollectionTables
  ): string {
    return targetTables?.get(target) ?? getTableName(target);
  }

  /**
   * What happens to this row when the id it points at changes.
   *
   * The same rule as {@link relationOnDelete} and asked the same way, because
   * the column is the same column: `SET NULL` writes a null into it, so a
   * required relationship cannot carry that action on either side. Only the
   * DELETE half was ever checked, which left the identical impossible pair
   * reachable through `onUpdate` — MySQL refusing the constraint outright and
   * PostgreSQL accepting it and failing later, on the first update of a
   * referenced key, in production.
   *
   * Requiredness derives nothing here: an undeclared `onUpdate` is `no action`
   * whether or not the field is required, so only a declared `set null` can
   * reach the refusal.
   */
  private relationOnUpdate(field: FieldDefinition, refuse = true): string {
    const declared = field.options?.onUpdate;
    if (declared === undefined) return "no action";
    if (refuse && declared === "set null" && field.required) {
      throw NextlyError.validation({
        errors: [
          {
            path: `fields.${field.name}`,
            code: "REQUIRED_RELATION_CANNOT_SET_NULL",
            message:
              `"${field.name}" is required, so it cannot be emptied when the ` +
              `${field.type} it points at changes its id. Choose "cascade" to ` +
              `follow the new id, "restrict" to prevent the change, or make ` +
              `the field optional.`,
          },
        ],
        logContext: { field: field.name, onUpdate: declared },
      });
    }
    return declared;
  }

  /**
   * Every name this generator may have given one column's index, current first.
   *
   * Bounding long names changed what they are called, and an index already in a database still
   * carries the name it was created under. Looking only for the current one leaves the old index
   * in place while the field records that it was removed — the table then keeps enforcing
   * something the schema no longer says. The dialects even disagree on the legacy name: SQLite
   * stored it whole, PostgreSQL truncated it to 63 characters, and MySQL could not create it at
   * all, so an over-long name never existed there to find.
   *
   * Which of these the table actually has is decided by the live index list, never guessed.
   */

  /**
   * Every name this generator may have given one column's index, current first.
   *
   * Bounding long names changed what they are called, and an index already in a database still
   * answers to the name it was created under. Looking only for the current one leaves the old
   * index in place while the field records that it was removed. The dialects even disagree on
   * the legacy name: SQLite stored it whole, PostgreSQL truncated it to 63 characters, and
   * MySQL could not create an over-long one at all, so none exists there to find.
   *
   * Which of these the table actually has is decided by the live index list, never guessed.
   */
  /**
   * The names a column's UNIQUE index may carry, for the paths that REMOVE the column.
   *
   * Deliberately NOT part of `indexNameCandidates`. That list is also consulted when a field merely
   * turns its `index` flag off while staying unique, and a `uq_` name in it makes that path drop the
   * uniqueness itself — losing a guarantee the field still declares.
   */
  private uniqueIndexNameCandidates(
    tableName: string,
    column: string
  ): string[] {
    return [
      ...new Set([
        uniqueIndexNameForColumn(tableName, column),
        `uq_${tableName}_${column}`,
      ]),
    ];
  }

  private indexNameCandidates(tableName: string, column: string): string[] {
    const full = `idx_${tableName}_${column}`;
    const candidates = [indexNameForColumn(tableName, column), full];
    if (this.dialect === "postgresql") candidates.push(full.slice(0, 63));
    return [...new Set(candidates)];
  }

  /**
   * `CREATE INDEX` for one column, in the spelling the dialect accepts.
   *
   * MySQL cannot index a `BLOB`/`TEXT` column of any size without a key length and rejects the
   * statement outright, so a text-backed column is indexed by prefix. Rendered by the schema
   * pipeline's own rule, so the prefix and the types it applies to are the ones a migration file
   * and the dev push use. PostgreSQL and SQLite index the whole value.
   */
  private createIndexSql(
    tableName: string,
    column: string,
    columnType: string
  ): string | null {
    // Asked through the shared rule, which the desired schema reads too: an index only one of
    // them believes in is proposed by every diff and refused by every apply.
    if (!columnTypeIsIndexable(columnType, this.dialect)) return null;
    const sql = columnIndexSql(
      tableName,
      indexNameForColumn(tableName, column),
      column,
      columnType,
      this.dialect,
      name => this.quoteIdentifier(name)
    );
    return `${sql};`;
  }

  /**
   * `DROP INDEX` for one column's index, in the spelling the dialect accepts.
   *
   * Emitted before the column it names: SQLite refuses `DROP COLUMN` while any index still
   * references the column, reporting it as a missing column inside the index rather than as the
   * removal it refused.
   */
  private dropIndexSql(tableName: string, indexName: string): string {
    const name = this.quoteIdentifier(indexName);
    if (this.dialect === "mysql") {
      return `DROP INDEX ${name} ON ${this.quoteIdentifier(tableName)};`;
    }
    return `DROP INDEX IF EXISTS ${name};`;
  }

  /**
   * A field-group field's association moved to its new name, when the change renames one and
   * renames no column: a field group's instances are keyed by the field name in its own table, so
   * a rename that emits no DDL would leave every existing row keyed by the old name and reads would
   * return no nested data. Only an unambiguous removed/added pair whose referenced slugs are
   * identical is moved; anything else is a remove and an add of different field groups.
   */
  private associationMove(
    tableName: string,
    oldFields: FieldDefinition[],
    newFields: FieldDefinition[],
    options?: {
      associationRename?: AssociationRename;
      fieldGroupTableNames?: ReadonlyMap<string, string>;
    }
  ): { rename: AssociationRename; statements: string[] } | null {
    // The caller's pair wins: it was detected from the save's full field lists, which these
    // arguments may be a filtered subset of.
    const groupRename =
      options?.associationRename ??
      this.detectFieldGroupAssociationRename(oldFields, newFields);
    if (!groupRename) return null;
    // The registry resolves the physical table: comp_ today, fg_ or a historical custom name
    // once the storage migration has run, so the name is passed in per slug rather than derived
    // here. A slug with no resolved name has no record and no table: nothing to move.
    const groupTables = fieldGroupSlugList(groupRename.to).flatMap(slug => {
      const groupTable = options?.fieldGroupTableNames?.get(slug);
      return groupTable === undefined ? [] : [groupTable];
    });
    // The same statements `migrate:create` writes for a rename it is told keeps the rows.
    const statements = fieldGroupRowMoves({
      dialect: this.dialect,
      parentTable: tableName,
      from: groupRename.from.name,
      to: groupRename.to.name,
      groupTables,
    }).map(statement => `${statement};`);
    return { rename: groupRename, statements };
  }

  /**
   * The statements that move a renamed field-group field's association to its
   * new name (`associationMove`), when the change renames no column, as the
   * change's migration file decides it; none otherwise. What the push runs
   * beside its diff and what a Builder save writes into its file are both
   * read here, so the two cannot move it differently.
   */
  associationStatements(
    tableName: string,
    oldFields: FieldDefinition[],
    newFields: FieldDefinition[],
    options?: {
      associationRename?: AssociationRename;
      fieldGroupTableNames?: ReadonlyMap<string, string>;
    }
  ): string[] {
    if (this.detectFieldRename(oldFields, newFields) !== null) return [];
    return (
      this.associationMove(tableName, oldFields, newFields, options)
        ?.statements ?? []
    );
  }

  /**
   * What a collection change needs beside the schema pipeline's push, which leaves these tables
   * out of its diff: a renamed field-group field's association, and the junction tables of
   * many-to-many fields. The same statements the change's migration file carries for them, from
   * the same lists, so this database and one built from the files end alike.
   *
   * `oldFields` / `newFields` are the lists the main diff is planned on; the junctions are decided
   * on the full lists when those are a localized collection's shared subset.
   */
  statementsBesideThePush(
    tableName: string,
    oldFields: FieldDefinition[],
    newFields: FieldDefinition[],
    options?: {
      associationRename?: AssociationRename;
      fieldGroupTableNames?: ReadonlyMap<string, string>;
      junctionFields?: { old: FieldDefinition[]; new: FieldDefinition[] };
      /** The registry's table for each collection, which a junction's key to its target references. */
      targetTables?: CollectionTables;
    }
  ): string[] {
    return [
      ...this.associationStatements(tableName, oldFields, newFields, options),
      ...this.junctionLifecycle(
        tableName,
        options?.junctionFields?.old ?? oldFields,
        options?.junctionFields?.new ?? newFields,
        options?.targetTables
      ),
    ];
  }

  /**
   * The literal that backfills existing rows when a required column is added, or null when the
   * field's type states none.
   *
   * A relationship is the case with no answer: every id the generator could write references a
   * row that does not exist, and `DEFAULT NULL` does not satisfy `NOT NULL` on any dialect.
   */
  /**
   * The literal an added column gives the rows that already exist, or null when they get NULL:
   * a required column's backfill, or a stated default. The same answer the ADD below writes, for a
   * precondition that has to know before the statement runs (two rows given one value cannot take
   * a unique index).
   */
  addedColumnBackfill(field: FieldDefinition): string | null {
    return field.required || field.default !== undefined
      ? this.requiredColumnBackfill(field)
      : null;
  }

  /**
   * The value the rows already there are filled with when this required column is added, bound by
   * the apply rather than written into the column's definition: the field's stated default, or
   * the empty its type backfills with, as `requiredColumnBackfill` writes it in SQL. `undefined`
   * where nothing satisfies NOT NULL.
   */
  addedColumnFillValue(field: FieldDefinition, now: Date): unknown {
    if (field.default !== undefined) {
      const value: unknown = field.default;
      // SQLite's driver binds no boolean.
      if (this.dialect === "sqlite" && typeof value === "boolean") {
        return Number(value);
      }
      // A stated date is bound as the moment it names, in whatever form it was
      // typed ("2026-01-02", an offset time): a Date, which every driver binds
      // as one, or on SQLite, which keeps a date as its epoch seconds, those, as
      // `formatDefaultValue` writes it into the migration file. A plugin type is judged by what it
      // stores, so one stored as a timestamp is bound as a date too.
      if (storageTypeToken(field) === "date") {
        const at =
          value instanceof Date
            ? value
            : typeof value === "string"
              ? new Date(value)
              : null;
        if (at !== null && !Number.isNaN(at.getTime())) {
          return storedDateValue(at, this.dialect);
        }
      }
      // No driver binds an object or an array as JSON: SQLite refuses one, and PostgreSQL's
      // driver turns an array into an array literal. A JSON default is bound as its text, which
      // every dialect's JSON column reads back as written.
      return value !== null &&
        typeof value === "object" &&
        !(value instanceof Date)
        ? JSON.stringify(value)
        : value;
    }
    return backfillValueForType(
      {
        type: field.type,
        field,
        dialect: this.dialect,
        // The same list decision as the SQL literal `requiredColumnBackfill` writes, so a
        // required hasMany the preflight accepts is filled with `[]` here too.
        jsonArrayTypes: this.backfillJsonArrayTypes(field.type, field),
      },
      now
    );
  }

  /**
   * Whether a field's default is written onto its column. Not for a Single's table: a Single's
   * field defaults are the application's, applied when its document is written, as a collection's
   * are wherever a Builder save is written as a migration, and as the schema a migration is
   * written from describes the column. A collection's table made here, where no such writer is
   * set up, keeps them as it always has.
   */
  private fieldDefaultsAreColumns(isSingle: boolean | undefined): boolean {
    return isSingle !== true;
  }

  /**
   * A column added to a table holding rows, filled with `fill` and left with no default.
   * PostgreSQL and MySQL take the value as the column's default for the one statement that adds
   * it, then drop the default. SQLite can drop no default, so there the column is added open and
   * filled; a required one is handed to the caller's rebuild to be made NOT NULL
   * (`onSqliteNullability`).
   */
  private fillThenDropDefault(
    tableName: string,
    columnName: string,
    type: string,
    fill: string,
    required: boolean,
    onSqliteNullability:
      | ((column: string, required: boolean) => void)
      | undefined
  ): string[] {
    const table = this.quoteIdentifier(tableName);
    const column = this.quoteIdentifier(columnName);
    if (this.dialect === "sqlite") {
      if (required) onSqliteNullability?.(columnName, true);
      return [
        `ALTER TABLE ${table} ADD COLUMN ${column} ${type};`,
        `UPDATE ${table} SET ${column} = ${fill};`,
      ];
    }
    // MySQL takes no literal default on a TEXT or BLOB column, which a Single's text field is
    // there, but takes an expression in parentheses on any column, and the default is dropped
    // straight after.
    const given = this.dialect === "mysql" ? `(${fill})` : fill;
    return [
      `ALTER TABLE ${table} ADD COLUMN ${column} ${type}${required ? " NOT NULL" : ""} DEFAULT ${given};`,
      `ALTER TABLE ${table} ALTER COLUMN ${column} DROP DEFAULT;`,
    ];
  }

  /**
   * The SQL value a Single's existing row is filled with when a required field is added: the
   * default the field states (`default`, or `defaultValue` as code and the Schema Builder spell
   * it), where that value can be written as a literal of the column's own form; otherwise the
   * type's empty, as before a default was read here (`requiredColumnBackfill`).
   *
   * Only built-in types whose value needs no check beyond its form are taken:
   * - text kinds as text, which MySQL gets as a hex literal (`quoteExpressionSqlDefault`), since
   *   there a backslash escapes the quote after it and a doubled quote alone could end the
   *   literal early;
   * - a number that is finite, a checkbox's boolean, a JSON value, and a date as the moment it
   *   names, in the form the dialect stores (`storedDateValue`), never a JavaScript date string.
   * A relationship's or upload's id may name no row, and the statements adding the column would
   * already be applied when the foreign key refuses it; a contributed type's value is that type's
   * to validate; a password is only ever stored as a hash; a function default is the
   * application's to work out per document. None of these are taken.
   */
  private singleRowFill(field: FieldDefinition): string | null {
    return (
      this.statedFill(field)?.literal ??
      this.requiredColumnBackfill({ ...field, default: undefined })
    );
  }

  /**
   * The stated default a Single's existing row is filled with when this field is added,
   * as the application would write it, or `undefined` where the row takes its type's empty
   * instead. The value `singleRowFill` writes, for the precondition that judges it against the
   * field's own rules before any statement runs.
   */
  singleRowFillValue(field: FieldDefinition): unknown {
    return this.statedFill(field)?.value;
  }

  /** The stated default `singleRowFill` takes, with its SQL literal; null where none is taken. */
  private statedFill(
    field: FieldDefinition
  ): { value: unknown; literal: string } | null {
    const stated =
      field.default !== undefined
        ? field.default
        : (field as { defaultValue?: unknown }).defaultValue;
    if (stated === undefined || stated === null) return null;
    const literal = this.statedFillLiteral(field, stated);
    return literal === null ? null : { value: stated, literal };
  }

  /**
   * `stated` as the SQL literal `statedFill` takes, or null where it is not taken: whether it is
   * taken is `statedDefaultFits`, the one answer the first document's default is held to as well.
   */
  private statedFillLiteral(
    field: FieldDefinition,
    stated: unknown
  ): string | null {
    if (!statedDefaultFits(field, stated)) return null;
    if (STATED_TEXT_TYPES.has(field.type)) {
      return quoteExpressionSqlDefault(String(stated), this.dialect);
    }
    switch (field.type) {
      case "number":
        return String(stated);
      case "checkbox":
        return this.formatDefaultValue(stated, "checkbox");
      case "json":
        // Serialized whatever it is, as the first document's write does, so the string "hello"
        // is stored as `"hello"` and not as the bare text `hello`, which is no JSON.
        return this.formatDefaultValue(JSON.stringify(stated), "json");
      case "date":
        return this.statedDateLiteral(stated);
      default:
        return null;
    }
  }

  /**
   * A stated date as the moment it names, in the form the dialect stores it (`storedDateValue`):
   * epoch seconds on SQLite, an ISO moment elsewhere, which holds no quote.
   */
  private statedDateLiteral(stated: unknown): string | null {
    const at = statedMoment(stated);
    if (at === null) return null;
    const stored = storedDateValue(at, this.dialect);
    return typeof stored === "number"
      ? String(stored)
      : quotedSqlString(stored);
  }

  private requiredColumnBackfill(field: FieldDefinition): string | null {
    const literal =
      field.default !== undefined
        ? this.formatDefaultValue(field.default, field.type)
        : this.getDefaultValueForType(field.type, field);
    // `NULL` is the absence of an answer however it was arrived at. Read from the explicit
    // default it is a contradiction with the required flag; derived from the type it is the
    // relationship case. Neither satisfies NOT NULL, so both are reported the same way.
    return literal === "NULL" ? null : literal;
  }

  /**
   * The CHECK clauses a field's validation puts on its column: a name kept in camelCase is
   * stored in its snake_case column. A relationship holding a list is a JSON column, which no
   * scalar bound applies to, so it gets none.
   */
  private validationChecks(f: FieldDefinition): string[] {
    if (!f.validation || relationshipStoresJson(f)) return [];
    const checks: string[] = [];
    if (f.validation.min !== undefined) {
      checks.push(
        `${this.quoteIdentifier(toSnakeCase(f.name))} >= ${f.validation.min}`
      );
    }
    if (f.validation.max !== undefined) {
      checks.push(
        `${this.quoteIdentifier(toSnakeCase(f.name))} <= ${f.validation.max}`
      );
    }
    if (
      f.validation.minLength !== undefined &&
      (f.type === "text" ||
        f.type === "textarea" ||
        f.type === "email" ||
        f.type === "password" ||
        f.type === "code")
    ) {
      checks.push(
        `LENGTH(${this.quoteIdentifier(toSnakeCase(f.name))}) >= ${f.validation.minLength}`
      );
    }
    if (f.validation.regex && this.dialect !== "sqlite") {
      // Validate regex pattern first
      // Note: SQLite doesn't have built-in regex support, so we skip this for SQLite
      this.validationService.validateRegexPattern(f.name, f.validation.regex);
      // Escape single quotes to prevent SQL injection
      const escapedRegex = f.validation.regex.replace(/'/g, "''");

      if (this.dialect === "mysql") {
        checks.push(
          `${this.quoteIdentifier(toSnakeCase(f.name))} REGEXP '${escapedRegex}'`
        );
      } else {
        checks.push(
          `${this.quoteIdentifier(toSnakeCase(f.name))} ~ '${escapedRegex}'`
        );
      }
    }
    return checks;
  }

  /**
   * Generate SQL migration for creating a new collection table
   *
   * @param tableName - The name of the table to create
   * @param fields - Field definitions for the table
   * @param options - Optional configuration (reserved for future use)
   */
  generateMigrationSQL(
    tableName: string,
    fields: FieldDefinition[],
    _options?: {
      isSingle?: boolean;
      /**
       * When true, inject a system `status` column ('draft' | 'published',
       * default 'draft', NOT NULL) so collections / singles that opt into
       * the Draft/Published lifecycle can persist the per-entry status.
       *
       * Without this, the Builder UI would persist `status: true` on
       * `dynamic_collections.status` but the data table (`dc_<slug>` or
       * `single_<slug>`) wouldn't have a column to write to, and the
       * first INSERT would fail with "table dc_X has no column named
       * status". Mirrors the runtime schema generator's `status` option
       * so the Drizzle table descriptor and the physical DDL stay in
       * lockstep.
       */
      hasStatus?: boolean;
      /**
       * i18n: when true, translatable fields are omitted from this (main) table's
       * CREATE — they live in the companion `<table>_locales` table. Mirrors the
       * runtime schema generator so the physical DDL and the Drizzle descriptor
       * stay in lockstep for a UI-created localized collection.
       */
      localized?: boolean;
      /** The registry's table for each collection, which a relationship's key references. */
      targetTables?: CollectionTables;
    }
  ): string {
    // A list marked unique is refused as declared, nested and translated ones included, before
    // the fields are narrowed to those stored on this row and before any SQL is made: every road
    // to this create, a save or not, meets the same refusal.
    refuseUniqueOnList(tableName, fields, this.dialect);
    // The fields whose columns sit on this row, as its table stores them (`rowColumnFields`).
    const stored = this.rowColumnFields(tableName, fields, _options);
    // Refuse an unusable decimal shape before any of it becomes SQL.
    this.assertDecimalDimensions(stored);
    // A Single's field defaults are the application's (`fieldDefaultsAreColumns`).
    const columnDefaults = this.fieldDefaultsAreColumns(_options?.isSingle);

    const constraints: string[] = [];
    const checks: string[] = [];
    const junctionTables: string[] = [];

    // i18n: drop translatable fields from the main table when localized (they go to
    // the companion). Uses the shared classifier so main/companion agree on the split, over the
    // declared list as the companion reads it: a field inside a group with no name stays here.
    const translated = _options?.localized
      ? new Set(resolveLocalizedFieldNames(fields, true))
      : new Set<string>();
    const mainFields = stored.filter(f => !translated.has(f.name));

    const columns = mainFields
      .map(f => {
        // Component and field-group fields store their data in separate tables and
        // are stripped from the parent row on write, so they get no parent
        // column (a NOT NULL one would break every insert).
        if (!fieldProducesColumn(f)) {
          return null;
        }

        const type = this.newColumnType(f);
        const nullable = f.required ? "NOT NULL" : "";

        // Uniqueness is a named index (below), and inline only where this dialect cannot key the
        // column, for a field marked unique and a one-to-one alike: the desired schema declares
        // `uq_<table>_<column>` for both, so a named index is the one spelling the diff, the
        // migration file and this create agree on.
        const unique =
          this.columnIsUnique(f) && !this.uniquenessCanBeAnIndex(type)
            ? "UNIQUE"
            : "";

        const defaultVal =
          columnDefaults && f.default !== undefined && f.default !== null
            ? `DEFAULT ${this.formatDefaultValue(f.default, f.type)}`
            : "";

        checks.push(...this.validationChecks(f));

        // A relationship's foreign key, as `relationshipForeignKey` describes
        // it: the same description the push pipeline's desired schema reads,
        // so the key a table is created with and the key a later push expects
        // are one key.
        const fk = this.relationshipForeignKey(
          tableName,
          f,
          true,
          _options?.targetTables
        );
        if (fk !== null) {
          constraints.push(
            `  CONSTRAINT ${this.quoteIdentifier(fk.name)} FOREIGN KEY (${this.quoteIdentifier(fk.columns[0])}) REFERENCES ${this.quoteIdentifier(fk.referencesTable)}(${this.quoteIdentifier(fk.referencesColumns[0])}) ON DELETE ${this.mapOnDeleteAction(fk.onDelete)} ON UPDATE ${this.mapOnUpdateAction(fk.onUpdate)}`
          );
        }

        // Convert camelCase field names to snake_case for column names
        // (matches the convention used by CollectionEntryService)
        const colName = toSnakeCase(f.name);
        return `  ${this.quoteIdentifier(colName)} ${type} ${nullable} ${unique} ${defaultVal}`.trim();
      })
      .filter(Boolean)
      .join(",\n");

    // Collect all column/constraint definitions into an array and join at
    // the end. The old approach appended each piece to `sql` with a
    // hardcoded trailing comma (e.g. `"slug" text NOT NULL,\n`). When
    // `columns` is empty (no user-defined fields), that left a dangling
    // comma before the timestamp section, producing invalid SQL.
    const allColumnDefs: string[] = [];

    // System columns, rendered from the one list that defines them rather than restated here.
    // Restating them is how a newly added system column reached the runtime schema and missed the
    // physical table: the generated SELECT then names a column that does not exist and every read
    // of the entity fails. Iterating the list — rather than sourcing each column in place — is
    // what makes that impossible, since a new entry needs no edit here to be created.
    //
    // A field that produces no column must not suppress the system title or slug column, or the
    // table would have neither: a component and a many-to-many relationship both keep their values
    // in their own tables. Asked through the shared predicate rather than a list of the types this
    // file remembers, because the runtime schema and the diff ask it that way and all three have to
    // reach the same answer.
    //
    // Matched on the COLUMN the field becomes rather than on its declared name. An author writing
    // `Title` means the same column, and comparing the raw name would inject the system one beside
    // it — two columns of the same name, which no dialect will create.
    const declaresColumn = (column: string) =>
      stored.some(
        f =>
          typeof f.name === "string" &&
          toSnakeCase(f.name) === column &&
          fieldProducesColumn(f)
      );
    const hasTitleField = declaresColumn("title");
    const hasSlugField = declaresColumn("slug");
    // A single is one global row with no per-user owner, so it gets no
    // `created_by`. Prefer the explicit flag, but fall back to the `single_` table prefix so this
    // stays in lockstep with the runtime schema and the diff, which derive it from the name, even
    // when a caller omits the option.
    const isSingleTable =
      _options?.isSingle === true || tableName.startsWith("single_");

    for (const systemColumn of getSystemColumnDescriptors(this.dialect, {
      hasTitleField,
      hasSlugField,
      hasStatus: _options?.hasStatus === true,
      isSingle: isSingleTable,
    })) {
      allColumnDefs.push(
        `  ${renderSystemColumnSql(systemColumn, name => this.quoteIdentifier(name))}`
      );
    }

    // user-defined columns (may be multi-line, already comma-separated internally)
    if (columns.length > 0) {
      allColumnDefs.push(columns);
    }

    // CHECK constraints
    if (checks.length > 0) {
      allColumnDefs.push(
        `  CONSTRAINT ${this.quoteIdentifier(`chk_${tableName}_validation`)} CHECK (${checks.join(" AND ")})`
      );
    }

    // FK constraints (each already indented)
    for (const c of constraints) {
      allColumnDefs.push(c);
    }

    let sql = `-- Create dynamic collection: ${tableName}
CREATE TABLE IF NOT EXISTS ${this.quoteIdentifier(tableName)} (
${allColumnDefs.join(",\n")}
);`;

    // Generate many-to-many junction tables
    fields.forEach(f => {
      if (usesJunctionTable(f) && f.options?.target) {
        const junctionTableSQL = this.generateJunctionTable(
          tableName,
          f,
          _options?.targetTables
        );
        junctionTables.push(junctionTableSQL);
      }
    });

    // Add indexes for fields that benefit from indexing
    const indexStatements: string[] = [];

    // A relationship is indexed for JOIN performance whether or not it was asked for, and every
    // other column only on request; `columnIsIndexed` holds both rules, and the ALTER path reads
    // the same one so a column added later is indexed the way the same column created here is.
    // Use mainFields so a localized field (relocated to the companion) doesn't get an index on a
    // column the main table no longer has.
    mainFields.forEach(f => {
      if (this.columnIsIndexed(f)) {
        // Use the snake_case column name for both the index name and the
        // indexed column so this matches the actual physical column (created
        // snake_cased) and the migrate:create desired-state index naming.
        const col = toSnakeCase(f.name);
        // The same question as the unique index above, and it has to reach the same answer: this
        // shapes an index over a column this statement is creating, so it judges the type being
        // created rather than the one the legacy renderer would have chosen.
        const indexSql = this.createIndexSql(
          tableName,
          col,
          this.newColumnType(f)
        );
        if (indexSql) indexStatements.push(indexSql);
      }
    });

    // Uniqueness is a NAMED index, never a column-level `UNIQUE` inside CREATE TABLE.
    //
    // An inline constraint is anonymous: the server names its backing index, and on SQLite that is
    // an internal `sqlite_autoindex_*` which no statement can reference or drop. Nothing downstream
    // can then track it — so the desired schema, which declares `uq_<table>_<column>`, disagreed
    // with every table that had one, and the disagreement is only resolvable by rebuilding the
    // table. It also made a `unique: true` column impossible to drop on SQLite, since the constraint
    // outlives every index drop.
    //
    // A field marked unique and a one-to-one alike (`plannedUniqueIndexName` asks `columnIsUnique`):
    // the desired schema declares the same named index for both.
    mainFields.forEach(f => {
      if (this.plannedUniqueIndexName(tableName, f) === null) return;
      indexStatements.push(this.uniqueIndexSql(tableName, toSnakeCase(f.name)));
    });

    // For now, we'll add it as it's a common pattern in most applications
    // This can be made configurable in the future via collection settings
    // Note: SQLite doesn't support DESC in CREATE INDEX, only in ORDER BY
    // Note: MySQL 5.7 doesn't support IF NOT EXISTS for CREATE INDEX
    let createdAtIndex = "";
    if (this.dialect === "sqlite") {
      createdAtIndex = `CREATE INDEX IF NOT EXISTS ${this.quoteIdentifier(indexNameForColumn(tableName, "created_at"))} ON ${this.quoteIdentifier(tableName)}(${this.quoteIdentifier("created_at")});`;
    } else if (this.dialect === "mysql") {
      createdAtIndex = `CREATE INDEX ${this.quoteIdentifier(indexNameForColumn(tableName, "created_at"))} ON ${this.quoteIdentifier(tableName)}(${this.quoteIdentifier("created_at")} DESC);`;
    } else {
      createdAtIndex = `CREATE INDEX IF NOT EXISTS ${this.quoteIdentifier(indexNameForColumn(tableName, "created_at"))} ON ${this.quoteIdentifier(tableName)}(${this.quoteIdentifier("created_at")} DESC);`;
    }
    indexStatements.push(createdAtIndex);

    // Index the owner column on collections. Owner-only reads/lists/counts and
    // bulk-by-query enumeration all filter on `created_by`, so without an index
    // a large owner-scoped collection would full-scan the primary access-control
    // predicate. Collections only — singles/components never carry the column,
    // mirroring the column gate above. Plain (non-unique) index; users cannot
    // request one on this reserved field, so it is injected here.
    if (!isSingleTable) {
      const ownerIndexName = indexNameForColumn(tableName, "created_by");
      const ownerIndex =
        this.dialect === "mysql"
          ? `CREATE INDEX ${this.quoteIdentifier(ownerIndexName)} ON ${this.quoteIdentifier(tableName)}(${this.quoteIdentifier("created_by")});`
          : `CREATE INDEX IF NOT EXISTS ${this.quoteIdentifier(ownerIndexName)} ON ${this.quoteIdentifier(tableName)}(${this.quoteIdentifier("created_by")});`;
      indexStatements.push(ownerIndex);
    }

    // Add unique index for slug column (automatically available for all collections and singles)
    let slugIndex = "";
    if (this.dialect === "sqlite") {
      slugIndex = `CREATE UNIQUE INDEX IF NOT EXISTS ${this.quoteIdentifier(indexNameForColumn(tableName, "slug"))} ON ${this.quoteIdentifier(tableName)}(${this.quoteIdentifier("slug")});`;
    } else if (this.dialect === "mysql") {
      slugIndex = `CREATE UNIQUE INDEX ${this.quoteIdentifier(indexNameForColumn(tableName, "slug"))} ON ${this.quoteIdentifier(tableName)}(${this.quoteIdentifier("slug")});`;
    } else {
      slugIndex = `CREATE UNIQUE INDEX IF NOT EXISTS ${this.quoteIdentifier(indexNameForColumn(tableName, "slug"))} ON ${this.quoteIdentifier(tableName)}(${this.quoteIdentifier("slug")});`;
    }
    indexStatements.push(slugIndex);

    // Append index statements
    if (indexStatements.length > 0) {
      sql += "\n--> statement-breakpoint\n";
      sql += indexStatements.join("\n--> statement-breakpoint\n");
    }

    // Append junction tables
    if (junctionTables.length > 0) {
      sql += "\n--> statement-breakpoint\n";
      sql += junctionTables.join("\n--> statement-breakpoint\n");
    }

    return sql;
  }

  /**
   * Generate ALTER TABLE migration for updating a collection
   *
   * Note: SQLite has very limited ALTER TABLE support:
   * - ADD COLUMN is supported
   * - DROP COLUMN is supported (SQLite 3.35.0+)
   * - ALTER COLUMN (change type, nullability) is NOT supported
   *
   * For complex schema changes in SQLite, a table rebuild is required. A
   * nullability change is handed to the caller (`onSqliteNullability`), and so is
   * a type change (`onSqliteTypeChange`); the caller rebuilds the table.
   */
  generateAlterTableMigration(
    tableName: string,
    declaredOldFields: FieldDefinition[],
    declaredNewFields: FieldDefinition[],
    options?: {
      /**
       * Previous Draft/Published flag — pass `existing.status === true` so
       * the diff knows whether the table currently has a `status` column.
       */
      wasStatus?: boolean;
      /**
       * The full old and new field lists, for the junction tables, when the
       * lists above are a localized collection's shared subset. A junction
       * is not a column: a localized many-to-many sits in neither shared
       * list, and its table must still be created, renamed or dropped.
       */
      junctionFields?: { old: FieldDefinition[]; new: FieldDefinition[] };
      /**
       * New Draft/Published flag — pass the toggle value the user is
       * saving so the diff can ADD or DROP the `status` column when the
       * lifecycle is enabled or disabled. Pairs with `wasStatus`.
       */
      hasStatus?: boolean;
      /**
       * Whether the table already holds rows, read from the live table by `tableHasRows`.
       *
       * Only a required column whose type states no backfill consults it, and only to decide
       * between emitting the column and refusing the edit. Undefined means the caller did not
       * look, which is read as "may have rows": guessing empty produces a statement that
       * PostgreSQL and MySQL reject and that SQLite accepts before rejecting every insert.
       */
      tableHasRows?: boolean;
      /**
       * Foreign-key constraint names by column, read from the live table by
       * `readForeignKeyColumns`.
       *
       * Which columns carry one is not derivable from the fields: on SQLite the ALTER path
       * cannot attach a foreign key, so a relationship added by an edit has none while the same
       * field created with its table does. Undefined is read as "none known", which leaves the
       * drop exactly as it behaved before anything was measured.
       */
      foreignKeysByColumn?: ReadonlyMap<string, readonly string[]>;
      /**
       * The type each column currently has, as the catalog reports it, read by
       * `queryLiveColumnTypes`.
       *
       * Only MySQL's `MODIFY` consults it, and only to restate a column it is not otherwise
       * changing. MySQL restates the whole definition on every `MODIFY`, so a requiredness toggle
       * has to name a type; naming a RENDERED one asks which renderer built this column, and after
       * the create path moved to the descriptor there is no static answer — a column built by an
       * older version carries the legacy type and a new one carries the descriptor's. The catalog
       * knows, so it is asked rather than predicted. Undefined means the caller did not look, and
       * the legacy rendering is used, which is the behaviour this had before the question arose.
       */
      liveColumnTypes?: ReadonlyMap<string, string>;
      /**
       * The columns that currently hold at least one NULL, read from the live table by
       * `readColumnNullState`.
       *
       * Consulted before a column is made NOT NULL. Whether a column can take that is a fact
       * about the ROWS, which no field definition records: the save says "required" and the data
       * decides whether that is possible. Undefined means the caller did not look, which leaves
       * the tightening exactly as it behaved before anything was measured.
       */
      columnsContainingNull?: ReadonlySet<string>;
      /**
       * The columns this save names that the live table does NOT have, read from the catalog by
       * `readColumnNullState`.
       *
       * Its own answer rather than a clean one. Such a column holds no nulls today because its
       * `ADD` has not been applied; applying it over a table that already has rows creates it
       * holding NULL in every one of them, so a tightening in the same deployment fails. Consulted
       * with `tableHasRows`, and refused whatever the definition says about a default: `default`
       * is the CURRENT registry state, not what the queued `ADD` wrote, so it cannot prove the
       * rows get backfilled. The precondition fails closed on that. Undefined means the caller did
       * not look.
       */
      columnsAbsentFromTable?: ReadonlySet<string>;
      /**
       * The index names the table carries, read from the live table by `readIndexNames`.
       *
       * Consulted before dropping one. Which columns are indexed is not derivable from the
       * fields: an index is created by whichever path added the column, and those paths have
       * not always agreed, so an identical field can be indexed on one table and not on
       * another. MySQL has no `DROP INDEX IF EXISTS`, so dropping an absent index aborts the
       * migration before the statements after it. Undefined means the caller did not look, and
       * the drop is then emitted only where the dialect can guard it itself.
       */
      indexNames?: ReadonlySet<string>;
      /**
       * The columns a single-column UNIQUE index covers, read from the live table by
       * `readUniqueColumns`. Consulted before a kept field is made unique, so an index that
       * already enforces it (left by a save MySQL refused part-way) is not created twice, and an
       * index that merely holds the expected name on another column is not taken for it.
       */
      uniqueColumns?: ReadonlyMap<string, string | null>;
      /**
       * The columns each whole-column index covers, by name, read by `readIndexColumns`. A plain
       * index this database already has is skipped in its own run only when the index of the
       * expected name really stands on that column.
       */
      indexColumns?: ReadonlyMap<string, readonly string[]>;
      /**
       * Physical table name per referenced field-group slug, resolved from the
       * REGISTRY by the caller. A field group's data table is whatever the
       * registry says it is — the storage migration renames comp_ tables to
       * fg_, and a slug may carry a historical custom name — so deriving the
       * name from the slug here would target a table that does not exist.
       */
      fieldGroupTableNames?: ReadonlyMap<string, string>;
      /**
       * A field-group association rename the caller detected from the FULL
       * field lists. Detection here sees only the lists it was handed, and a
       * caller that splits localized fields out of those lists would
       * otherwise hide a renamed localized field group from this generator —
       * the association migration is the caller's to hand over, detected on
       * its behalf from everything the save contains.
       */
      associationRename?: {
        from: FieldDefinition;
        to: FieldDefinition;
      };
      /**
       * Told, on SQLite, of each kept column whose nullability this change moves, with whether it
       * becomes NOT NULL. SQLite can't alter a column, so this renders no statement for it; a
       * caller that can rebuild the table once these statements have run applies it there.
       */
      onSqliteNullability?: (column: string, required: boolean) => void;
      /**
       * Told, on SQLite, of each kept column whose type this change moves, with the type it
       * becomes. SQLite can't alter a column, so this renders no statement for it; a caller that
       * can rebuild the table once these statements have run applies it there. The values are
       * judged before (a change that loses one is refused), so the rebuild's copy keeps them.
       */
      onSqliteTypeChange?: (column: string, change: SqliteTypeChange) => void;
      /**
       * The registry's table for each collection, which a relationship's key references: a
       * renamed target keeps the table it was created under. Undefined spells each target's table
       * from its slug, as before any collection could be renamed.
       */
      targetTables?: CollectionTables;
      /** The table is a Single's, whose field defaults are the application's (`fieldDefaultsAreColumns`). */
      isSingle?: boolean;
    }
  ): string {
    // A list marked unique is refused as declared, as at the create (`refuseDeclaredUniqueLists`).
    this.refuseDeclaredUniqueLists(tableName, declaredNewFields, options);
    // The fields whose columns sit on the row before and after, those inside a group with no name
    // among them, as the creating SQL reads them (`fieldsStoredOnRow`): the group has no name to
    // pair or to name a column by, and the fields it holds are columns that stay where they are.
    const oldFields = fieldsStoredOnRow(declaredOldFields);
    const newFields = fieldsStoredOnRow(declaredNewFields);
    // A Single's columns before and after, as its table stores them.
    const singleOld = this.singleRowFields(
      tableName,
      oldFields,
      options?.isSingle
    );
    const singleNew = this.singleRowFields(
      tableName,
      newFields,
      options?.isSingle
    );
    if (singleOld || singleNew) {
      return this.generateAlterTableMigration(
        tableName,
        singleOld ?? oldFields,
        singleNew ?? newFields,
        options
      );
    }
    // A collection's columns before and after, as a table keeping drafts stores them: its required
    // fields' columns accept NULL (`draftRowFields`), so making one required tightens no column.
    const draftOld = this.draftRowFields(
      tableName,
      oldFields,
      options?.wasStatus === true
    );
    const draftNew = this.draftRowFields(
      tableName,
      newFields,
      (options?.hasStatus ?? options?.wasStatus) === true
    );
    if (draftOld || draftNew) {
      return this.generateAlterTableMigration(
        tableName,
        draftOld ?? oldFields,
        draftNew ?? newFields,
        options
      );
    }
    // The added columns become SQL here too, so the same refusal applies.
    this.assertDecimalDimensions(newFields);
    const columnDefaults = this.fieldDefaultsAreColumns(options?.isSingle);

    // A precondition, so it runs before a single statement is written. Making a
    // column NOT NULL while a row still holds a null is refused by the server,
    // and by then the statements ahead of it have been applied — on MySQL
    // auto-committed, including the foreign-key replacement a relationship's
    // tightening is ordered behind, which leaves the table carrying no key at
    // all while the registry records the save as made.
    // Detected here rather than at its use below, because the precondition
    // needs the same pair: a renamed field is the same field, and two answers
    // to that question is what this whole pass keeps being bitten by. One call,
    // so an ambiguous-rename refusal is also raised once.
    const rename = this.detectFieldRename(oldFields, newFields);

    const statements: string[] = [`-- Update dynamic collection: ${tableName}`];

    // Status system column flip (enable / disable Draft/Published). When
    // turning ON, ADD COLUMN with default 'draft' so existing rows get
    // backfilled. When turning OFF, DROP COLUMN — SQLite 3.35+, MySQL,
    // and PostgreSQL all support this. We don't preserve the column when
    // toggling off because the user explicitly opted out of the lifecycle;
    // re-enabling later would re-add the column with default 'draft'.
    //
    // DROP fires only on an *explicit* `hasStatus: false`. Undefined is
    // treated as "leave the column alone" so a missing flag from any
    // caller can't accidentally strip Draft/Published.
    const wasStatus = options?.wasStatus === true;
    const hasStatus = options?.hasStatus === true;
    if (
      wasStatus !== hasStatus &&
      (hasStatus || options?.hasStatus === false)
    ) {
      // The columns the lifecycle owns, derived by asking the descriptor for the set with the
      // lifecycle on and again with it off: whatever only the first has is what enabling adds and
      // disabling removes. Naming `status` here instead is how the first-publication marker came
      // to be expected by the runtime schema while this toggle never created it — the runtime
      // schema reads the same descriptor, so a column added there arrives here for free.
      const isSingleTable = tableName.startsWith("single_");
      const forFlag = (flag: boolean) =>
        getSystemColumnDescriptors(this.dialect, {
          hasTitleField: false,
          hasSlugField: false,
          hasStatus: flag,
          isSingle: isSingleTable,
        });
      const withoutLifecycle = new Set(forFlag(false).map(c => c.name));
      const lifecycleColumns = forFlag(true).filter(
        c => !withoutLifecycle.has(c.name)
      );

      for (const column of lifecycleColumns) {
        statements.push(
          hasStatus
            ? `ALTER TABLE ${this.quoteIdentifier(tableName)} ADD COLUMN ${renderSystemColumnSql(column, name => this.quoteIdentifier(name))};`
            : `ALTER TABLE ${this.quoteIdentifier(tableName)} DROP COLUMN ${this.quoteIdentifier(column.name)};`
        );
      }
    }

    const oldFieldMap = new Map(oldFields.map(f => [f.name, f]));
    const newFieldMap = new Map(newFields.map(f => [f.name, f]));

    // Phase D (Option 2, 2026-05-01): structural rename detection.
    // Pre-Phase-D, this method diffed by name only — renaming a field
    // emitted DROP <old> + ADD <new>, destroying the column's data.
    // Now we detect "exactly one removed + exactly one added with
    // compatible types" as a rename and emit ALTER TABLE RENAME COLUMN
    // instead. Ambiguous cases (multiple removed/added) bail out to
    // the unsafe DROP+ADD path with a console.warn so the user sees
    // the data-loss risk.
    //
    // Limitation: when a rename happens together with an index toggle
    // or type change in the same save, only the RENAME is emitted —
    // index/type adjustments are silently skipped because the index/
    // modified loops below key on the new name and the rename pair
    // doesn't appear in oldFieldMap. Acceptable trade-off vs the
    // alternative (data destruction). Track as a follow-up; admin UI
    // ideally splits combined edits into two saves.
    let renamedFromName = rename?.from.name ?? null;
    let renamedToName = rename?.to.name ?? null;

    // What this save says a field WAS, by identity rather than by spelling,
    // asked in ONE place by everything that needs it.
    //
    // A renamed field is the same field under a new name, so an exact-name
    // lookup finds nothing for it and any pass keyed on one silently treats
    // the rename as carrying no other edit. That has now been the cause three
    // times — the action pass, the column pass, and the tightening
    // precondition — each resolving it separately and disagreeing with its
    // neighbour. A second implementation is what lets them diverge again.
    //
    // The names are read at CALL time, so a field-group association rename
    // reassigning them below is seen by the passes that run after it. The
    // precondition runs before that and is unaffected either way: a field
    // group produces no parent column, so it is never a column tightening.
    const previousDefinitionOf = (
      field: FieldDefinition
    ): FieldDefinition | undefined =>
      renamedToName !== null &&
      renamedFromName !== null &&
      field.name === renamedToName
        ? oldFieldMap.get(renamedFromName)
        : oldFieldMap.get(field.name);

    // Refuses before this method returns any SQL, which is what makes it a
    // precondition: the caller applies nothing it has not been handed.
    this.refuseTighteningOverNulls(newFields, previousDefinitionOf, options);

    if (rename) {
      const fromCol = toSnakeCase(rename.from.name);
      const toCol = toSnakeCase(rename.to.name);
      // Two spellings of one column — `foo_bar` to `FooBar` — are a rename in the config and no
      // change at all in the database. Emitting it anyway asks the dialect to rename a column to
      // its own name, which PostgreSQL rejects because the target already exists, failing an
      // update that has nothing to do. The pair still skips the add/drop loops below, so the
      // column is neither dropped nor re-added.
      if (fromCol !== toCol) {
        // RENAME COLUMN syntax is consistent across PG, MySQL 8.0+,
        // and SQLite 3.25+ — all dialects we support.
        statements.push(
          `ALTER TABLE ${this.quoteIdentifier(tableName)} RENAME COLUMN ${this.quoteIdentifier(fromCol)} TO ${this.quoteIdentifier(toCol)};`
        );
      }
    } else {
      // Rename detection returned null — possibly because the pair produces no
      // parent column (a field-group rename). Before falling through to the
      // add/drop loops, migrate the ASSOCIATION: a field group's instances are
      // keyed by the field name in its own table, so a rename that emitted no
      // DDL would leave every existing row keyed by the old field name and
      // reads would return no nested data. Only an unambiguous single
      // removed/added pair whose referenced slugs are identical is migrated —
      // anything else is a genuine remove+add of different field groups and
      // stays with the loops.
      // The caller's pair wins: it was detected from the save's full field
      // lists, which these arguments may be a filtered subset of.
      const association = this.associationMove(
        tableName,
        oldFields,
        newFields,
        options
      );
      if (association) {
        renamedFromName = association.rename.from.name;
        renamedToName = association.rename.to.name;
        statements.push(...association.statements);
      }
    }

    // Find added fields
    for (const field of newFields) {
      // Phase D: skip the renamed target — it's already been handled
      // above as ALTER TABLE RENAME COLUMN.
      if (field.name === renamedToName) continue;
      const previous = oldFieldMap.get(field.name);
      if (!previous || this.storageClassChanged(previous, field)) {
        // A many-to-many gets no column; its junction table is the
        // lifecycle pass's below, decided on the full field lists.
        if (usesJunctionTable(field)) continue;

        // Component and field-group fields store their data in a separate table, so
        // adding one must not ADD COLUMN on the parent table.
        if (!fieldProducesColumn(field)) {
          continue;
        }

        const type = this.newColumnType(field);
        const nullable = field.required ? "NOT NULL" : "";
        const addColName = toSnakeCase(field.name);

        // An existing row has no value for a column that did not exist a moment ago, so a
        // required one has to say what those rows get. Most types state something usable; a
        // relationship states nothing, because every id it could write references a row that
        // is not there. Emitting `DEFAULT NULL` anyway is what produced three different
        // failures: PostgreSQL reports the nulls it found, MySQL calls the default invalid,
        // and SQLite writes the column and then refuses every insert that omits it.
        //
        // With no rows to backfill there is nothing to state, and a plain NOT NULL is
        // accepted by all three. With rows, the value has to come from the author, so the
        // edit is refused and names the order that works.
        let defaultVal = "";
        // A Single's existing row is filled with the same value, given once and then taken away
        // (`fillThenDropDefault`); a field's own default is never kept on its column.
        let fillThenDrop: string | null = null;
        // An optional field of a Single is filled too where it states a default that is taken
        // (`singleRowFillValue`), as a column default would have filled it: the entry already
        // there gets the field's default, not NULL.
        const statesDefault = columnDefaults
          ? field.default !== undefined
          : this.singleRowFillValue(field) !== undefined;
        if (field.required || statesDefault) {
          // A Single's existing row takes the default the field states where it can be written
          // safely (`singleRowFill`); a collection's reads `default` alone, as it always has.
          const backfill = columnDefaults
            ? this.requiredColumnBackfill(field)
            : this.singleRowFill(field);
          if (backfill !== null && !columnDefaults) {
            fillThenDrop = backfill;
          } else if (backfill !== null) {
            defaultVal = `DEFAULT ${backfill}`;
          } else if (field.required && options?.tableHasRows !== false) {
            throw NextlyError.validation({
              errors: [
                {
                  path: `fields.${field.name}`,
                  code: "REQUIRED_COLUMN_NEEDS_BACKFILL",
                  message:
                    `"${field.name}" is required, but ${tableName} already has entries and ` +
                    `a ${field.type} has no default value to give them. Add the field as ` +
                    `optional, set a value on the existing entries, then mark it required.`,
                },
              ],
              logContext: { tableName, field: field.name, type: field.type },
            });
          }
        }
        // Uniqueness this dialect cannot enforce is refused BEFORE any statement is generated,
        // not attempted and left half-done. MySQL commits each DDL statement on its own, so
        // emitting the column and then a constraint it rejects leaves the column in place
        // WITHOUT the guarantee — and a bare column matches what the desired schema declares for
        // an unkeyable type, so the next reconcile sees nothing wrong and the uniqueness is
        // silently gone. There is no spelling that works here: MySQL refuses to key an unbounded
        // TEXT/BLOB either way, and cannot index JSON at all. Saying so is the only honest
        // outcome, and saying it first is what keeps the table untouched.
        if (this.columnIsUnique(field) && !this.uniquenessCanBeAnIndex(type)) {
          throw this.uniquenessNotEnforceable(tableName, field);
        }
        if (fillThenDrop !== null) {
          statements.push(
            ...this.fillThenDropDefault(
              tableName,
              addColName,
              type,
              fillThenDrop,
              field.required === true,
              options?.onSqliteNullability
            )
          );
        } else {
          statements.push(
            `ALTER TABLE ${this.quoteIdentifier(tableName)} ADD COLUMN ${this.quoteIdentifier(addColName)} ${type} ${nullable} ${defaultVal};`.trim()
          );
        }

        // SQLite doesn't support adding constraints separately via ALTER TABLE
        // Foreign keys and unique constraints must be defined at table creation
        // For PostgreSQL/MySQL, we can add them
        if (this.dialect !== "sqlite") {
          // The relationship's key as `relationshipForeignKey` describes it, the one answer the
          // CREATE also takes: none for a many-to-many, or for a relationship holding a list,
          // whose JSON column no key to one row can hold; to the table a renamed target kept.
          const fk = this.relationshipForeignKey(
            tableName,
            field,
            true,
            options?.targetTables
          );
          if (fk !== null) {
            statements.push(
              `ALTER TABLE ${this.quoteIdentifier(tableName)} ADD CONSTRAINT ${this.quoteIdentifier(fk.name)} FOREIGN KEY (${this.quoteIdentifier(addColName)}) REFERENCES ${this.quoteIdentifier(fk.referencesTable)}(${this.quoteIdentifier("id")}) ON DELETE ${this.mapOnDeleteAction(fk.onDelete)} ON UPDATE ${this.mapOnUpdateAction(fk.onUpdate)};`
            );
          }

          // A field marked unique and a one-to-one alike, under the name the desired schema
          // declares for both (`uniqueIndexNameForColumn`, kept within the identifier limit), so
          // the next diff finds it and plans nothing.
          if (this.columnIsUnique(field)) {
            statements.push(
              `ALTER TABLE ${this.quoteIdentifier(tableName)} ADD CONSTRAINT ${this.quoteIdentifier(uniqueIndexNameForColumn(tableName, addColName))} UNIQUE (${this.quoteIdentifier(addColName)});`
            );
          }
        } else {
          // SQLite adds no constraint to an existing table, so a unique index instead, for a
          // field marked unique and a one-to-one alike.
          if (this.columnIsUnique(field)) {
            statements.push(
              `CREATE UNIQUE INDEX IF NOT EXISTS ${this.quoteIdentifier(uniqueIndexNameForColumn(tableName, addColName))} ON ${this.quoteIdentifier(tableName)}(${this.quoteIdentifier(addColName)});`
            );
          }
        }

        // The index this column carries, for a column that did not exist before this save. The
        // index loop below compares a field against its previous state to catch a toggle, and a
        // field being added has no previous state to differ from, so neither the index requested
        // at the same moment as the column nor the one a relationship always carries was created
        // by either.
        if (this.columnIsIndexed(field)) {
          const addIndexSql = this.createIndexSql(tableName, addColName, type);
          if (addIndexSql) statements.push(addIndexSql);
        }
      }
    }

    // Find fields that were modified to add/remove an index
    for (const field of newFields) {
      // A field with no parent column has no index to add or drop. Asked through the shared
      // predicate: a many-to-many relationship has no column either, and indexing one emitted
      // CREATE INDEX against a name the table does not have, which fails the whole save.
      if (!fieldProducesColumn(field)) continue;
      const oldField = oldFieldMap.get(field.name);
      // A column the add loop just created already carries whatever index was requested with
      // it. Reading the toggle for one of those emits a second CREATE INDEX for the same
      // column under the same name.
      if (!oldField || this.storageClassChanged(oldField, field)) continue;
      // Whether the column is indexed by the field's rules, not its `.index` alone: a relationship's
      // is indexed whatever it says, so a type crossing that line adds or drops the index.
      const wasIndexed = this.columnIsIndexed(oldField);
      const isIndexed = this.columnIsIndexed(field);
      if (wasIndexed !== isIndexed) {
        const idxCol = toSnakeCase(field.name);
        if (isIndexed) {
          // Judged by the column as it stands in the database, which the caller reads: a repeater
          // or group is JSON on a table created now and text on one created before, and MySQL can
          // index only the second. Without the live types the legacy rendering stands, as before.
          const toggleIndexSql = this.createIndexSql(
            tableName,
            idxCol,
            options?.liveColumnTypes?.get(idxCol) ??
              this.mapFieldTypeToSQL(
                field.type,
                field.length,
                field.options,
                field.validation,
                field
              )
          );
          if (toggleIndexSql) statements.push(toggleIndexSql);
        } else {
          // Same guard as the removal path: turning an index off that the table never carried
          // aborts on MySQL, which cannot express `DROP INDEX IF EXISTS`.
          // And whichever name the table carries it under, for the same reason as the removal
          // path: bounding long names changed what they are called, and an index already in a
          // database still answers to the name it was created under.
          const known = options?.indexNames !== undefined;
          const present = this.indexNameCandidates(tableName, idxCol).find(
            name => options?.indexNames?.has(name) === true
          );
          if (known) {
            if (present !== undefined) {
              statements.push(this.dropIndexSql(tableName, present));
            }
          } else if (this.dialect !== "mysql") {
            statements.push(
              this.dropIndexSql(
                tableName,
                indexNameForColumn(tableName, idxCol)
              )
            );
          }
        }
      }
    }

    // Find removed fields
    for (const field of oldFields) {
      // Phase D: skip the renamed source — it's already been handled
      // above as ALTER TABLE RENAME COLUMN.
      if (field.name === renamedFromName) continue;
      // A field with no parent column has nothing to drop, and SQLite's DROP COLUMN has no
      // IF EXISTS to tolerate the absence. A many-to-many is in that set: its junction
      // table is the lifecycle pass's below.
      if (!fieldProducesColumn(field)) continue;
      const next = newFieldMap.get(field.name);
      if (!next || this.storageClassChanged(field, next)) {
        const dropCol = toSnakeCase(field.name);

        // A column that something references cannot simply be removed, and the three dialects
        // do not agree on what that costs. PostgreSQL drops the constraints that depend on the
        // column along with it, so it needs nothing here. MySQL keeps them and refuses the drop
        // until the constraint is named and removed first. SQLite cannot remove a constraint at
        // all: the column stays until the whole table is rebuilt around it, so the edit is
        // refused rather than sent to fail as a driver error the author cannot act on.
        // Everything attached to the column comes off before the column does. SQLite refuses
        // `DROP COLUMN` while an index still names it, and reports that as a missing column
        // inside the index rather than as the removal it refused. PostgreSQL and MySQL drop the
        // index with the column, so removing it first is redundant there and never wrong.
        //
        const foreignKeys = options?.foreignKeysByColumn?.get(dropCol);
        if (foreignKeys !== undefined) {
          if (this.dialect === "sqlite") {
            throw NextlyError.validation({
              errors: [
                {
                  path: `fields.${field.name}`,
                  code: "FOREIGN_KEY_DROP_UNSUPPORTED",
                  message:
                    `"${field.name}" cannot be removed on SQLite: the link it holds to another ` +
                    `collection is part of ${tableName}'s definition, and SQLite can only drop ` +
                    `one by rebuilding the table. Remove the field on PostgreSQL or MySQL, or ` +
                    `recreate the collection.`,
                },
              ],
              logContext: { tableName, field: field.name, column: dropCol },
            });
          }
          if (this.dialect === "mysql") {
            for (const constraint of foreignKeys) {
              statements.push(
                `ALTER TABLE ${this.quoteIdentifier(tableName)} DROP FOREIGN KEY ${this.quoteIdentifier(constraint)};`
              );
            }
          }
        }

        // After the constraint, before the column. MySQL enforces a foreign key THROUGH an
        // index and refuses to drop the one supporting it ("Cannot drop index: needed in a
        // foreign key constraint"), so the constraint has to go first; SQLite refuses to drop a
        // column an index still names, so the index has to go before that.
        //
        // Asked of the live table, not of the field: an index is created by whichever path
        // added the column, so a field that looks indexed may have none. MySQL cannot guard the
        // drop itself, so without the answer it is not attempted there.
        const indexIsKnown = options?.indexNames !== undefined;
        const present = this.indexNameCandidates(tableName, dropCol).find(
          name => options?.indexNames?.has(name) === true
        );
        if (indexIsKnown) {
          if (present !== undefined) {
            statements.push(this.dropIndexSql(tableName, present));
          }
        } else if (this.dialect !== "mysql") {
          statements.push(
            this.dropIndexSql(tableName, indexNameForColumn(tableName, dropCol))
          );
        }

        // The UNIQUE index, which is a separate object from the plain one above and may be present
        // without it. SQLite refuses to drop a column an index still names, so this has to go first.
        //
        // On PostgreSQL the same name can belong to a CONSTRAINT rather than to a free-standing
        // index, because the add-column path creates it with ADD CONSTRAINT. `DROP INDEX` on a
        // constraint-owned index is refused there, and the refusal aborts the migration before the
        // column drop that would have removed both. Dropping the constraint first covers that case
        // and is harmless when there is none; the index drop after it covers the create path, which
        // makes a free-standing index under the same name.
        const uniquePresent = this.uniqueIndexNameCandidates(
          tableName,
          dropCol
        ).find(name => options?.indexNames?.has(name) === true);
        if (uniquePresent !== undefined) {
          if (this.dialect === "postgresql") {
            statements.push(
              `ALTER TABLE ${this.quoteIdentifier(tableName)} DROP CONSTRAINT IF EXISTS ${this.quoteIdentifier(uniquePresent)};`
            );
          }
          statements.push(this.dropIndexSql(tableName, uniquePresent));
        }

        statements.push(
          builderDropColumnSql(
            this.dialect,
            this.quoteIdentifier(tableName),
            this.quoteIdentifier(dropCol)
          )
        );
      }
    }

    // Find modified fields
    // What a relationship does when the row it points at is deleted, or its
    // key updated. Its own pass, OUTSIDE the column loop, for two reasons that
    // both bit: an action is a property of the CONSTRAINT, so an edit to one
    // changes no column and the loop below — which runs only for a field whose
    // column moved — never sees it; and that loop is skipped wholesale on
    // SQLite, which is the one dialect that has to REFUSE this edit rather
    // than ignore it.
    //
    // Split into two, because "outside the loop" does not say which SIDE. A
    // key becoming `SET NULL` needs its column relaxed first; every other move
    // needs to happen before the column is tightened. Each change says which
    // it is.
    const fkActionsBeforeColumns: string[] = [];
    const fkActionsAfterColumns: string[] = [];
    for (const field of newFields) {
      const previous = previousDefinitionOf(field);
      if (!previous) continue;
      // A field whose STORAGE moved is created by the add path, which writes
      // the column and its key together with the actions this save asks for.
      // Emitting here as well means a second `ADD CONSTRAINT` under the same
      // name: the migration aborts, and on MySQL the column and the first key
      // have already auto-committed. The column loop skips these for the
      // matching reason — the add path owns them.
      if (this.storageClassChanged(previous, field)) continue;
      const change = this.referentialActionStatements(
        tableName,
        toSnakeCase(previous.name),
        toSnakeCase(field.name),
        previous,
        field,
        options?.foreignKeysByColumn,
        options?.targetTables,
        columnDefaults
      );
      (change.emitAfterColumnWork
        ? fkActionsAfterColumns
        : fkActionsBeforeColumns
      ).push(...change.statements);
    }
    statements.push(...fkActionsBeforeColumns);

    // SQLite can't alter a column. A nullability change and a type change go to the caller, which
    // rebuilds the table once these statements have run (`onSqliteNullability`,
    // `onSqliteTypeChange`), as a migration file's rebuild makes them.
    if (this.dialect === "sqlite") {
      for (const { field, oldField } of this.alterableFields(
        newFields,
        previousDefinitionOf
      )) {
        // A column whose type moves, judged as the other dialects judge it (`columnChangeOf`): a
        // change of kind or name on the same type leaves the column as it is.
        const { before, described, columnChanged } = this.columnChangeOf(
          oldField,
          field
        );
        if (
          columnChanged &&
          before !== null &&
          described !== null &&
          before.dialectType !== described.dialectType
        ) {
          // With what the fields were: the key Nextly made for the field before, as it makes it
          // (`relationshipForeignKey`), and whether each field is unique (`columnIsUnique`). The
          // rebuild drops only that key, known by its whole identity, and an older one-to-one's
          // inline UNIQUE only where the field after is not unique.
          const formerKey = this.relationshipForeignKey(
            tableName,
            oldField,
            false,
            options?.targetTables
          );
          options?.onSqliteTypeChange?.(toSnakeCase(field.name), {
            type: described.dialectType,
            ...(formerKey === null ? {} : { formerKey }),
            formerUnique: this.columnIsUnique(oldField),
            unique: this.columnIsUnique(field),
          });
        }
        if (this.nullabilityChanged(oldField, field)) {
          options?.onSqliteNullability?.(
            toSnakeCase(field.name),
            field.required === true
          );
        }
      }
    } else {
      for (const { field, oldField } of this.alterableFields(
        newFields,
        previousDefinitionOf
      )) {
        // `isFieldModified` answers true for a nullability change too, a relationship's included:
        // the descriptor's `nullable` follows `required`. The type rewrite below stays gated on
        // `columnChanged`, so a field that arrives here only because its requiredness moved
        // restates nullability and nothing else.
        if (this.isFieldModified(oldField, field)) {
          const alterCol = toSnakeCase(field.name);
          const { before, type, columnChanged } = this.columnChangeOf(
            oldField,
            field
          );
          const nullabilityChanged = this.nullabilityChanged(oldField, field);

          if (this.dialect === "mysql") {
            // MySQL restates the WHOLE definition, so everything the column carries travels with
            // the type or it is dropped: nullability, and the default the create path emits from
            // `field.default`. A MODIFY that omits either silently removes it.
            //
            // Issued when the column's shape changed OR its nullability did, because on this dialect
            // one statement carries both.
            if (columnChanged || nullabilityChanged) {
              // 🔴 Which type a MODIFY restates depends on WHY it is being issued, and getting this
              // wrong rewrites a column nobody asked to change.
              //
              // Changing the storage means asking for the descriptor's answer. Changing only the
              // nullability means preserving what the column already IS, and MySQL leaves no third
              // option: the type has to be restated or the column definition is lost.
              //
              // 🔴 "What it already is" cannot be rendered. It used to be safe to render it — a
              // table this service built carried what this generator emitted — but the create path
              // now reads the canonical descriptor, so a column built by an older version carries
              // the legacy type while a new one carries the descriptor's, and no single renderer
              // is right for both. Rendering the legacy answer narrows a float created as `double`
              // to `decimal(10,2)`; rendering the descriptor's narrows a `select` created as
              // unbounded `text` to `varchar(255)`. Both truncate, for an edit that touched nothing
              // but a required flag.
              //
              // So the column's own type is read from the catalog and restated verbatim. A caller
              // that did not look falls back to the legacy rendering, which is what this did before
              // the two renderers could disagree about an existing column.
              const liveType = options?.liveColumnTypes?.get(alterCol);
              const restated = columnChanged
                ? type
                : (liveType ??
                  this.mapFieldTypeToSQL(
                    field.type,
                    field.length,
                    field.options,
                    field.validation,
                    field
                  ));
              statements.push(
                this.modifyColumnSql(
                  tableName,
                  alterCol,
                  field,
                  restated,
                  columnDefaults
                )
              );
            }
          } else if (!columnChanged) {
            // Nothing about the column moved. Nullability is still handled below.
            if (nullabilityChanged) {
              statements.push(
                field.required
                  ? `ALTER TABLE ${this.quoteIdentifier(tableName)} ALTER COLUMN ${this.quoteIdentifier(alterCol)} SET NOT NULL;`
                  : `ALTER TABLE ${this.quoteIdentifier(tableName)} ALTER COLUMN ${this.quoteIdentifier(alterCol)} DROP NOT NULL;`
              );
            }
          } else {
            // Rendered by the shared template rather than written out here, so this path and
            // `migrate:create` emit the same statement. It also carries the `USING` clause
            // PostgreSQL requires for cross-family changes, which the hand-written form omitted.
            statements.push(
              `${generateSQL(
                {
                  type: "change_column_type",
                  tableName,
                  columnName: alterCol,
                  fromType: before?.dialectType ?? type,
                  toType: type,
                },
                this.dialect
              )};`
            );

            if (nullabilityChanged) {
              if (field.required) {
                statements.push(
                  `ALTER TABLE ${this.quoteIdentifier(tableName)} ALTER COLUMN ${this.quoteIdentifier(alterCol)} SET NOT NULL;`
                );
              } else {
                statements.push(
                  `ALTER TABLE ${this.quoteIdentifier(tableName)} ALTER COLUMN ${this.quoteIdentifier(alterCol)} DROP NOT NULL;`
                );
              }
            }
          }
        }
      }
    }

    // A field kept whose `unique` flag changed: its index, which neither the column rewrite above
    // nor the add and remove loops create or drop. A field whose storage moved (a many-to-many
    // become a one-to-one) is left out: the add path writes its column with its index.
    statements.push(
      ...this.uniquenessToggleStatements(
        tableName,
        newFields.flatMap(field => {
          const previous = previousDefinitionOf(field);
          return previous && !this.storageClassChanged(previous, field)
            ? [{ previous, field }]
            : [];
        }),
        options
      )
    );

    // The keys whose new action is `SET NULL`, now that the columns they sit
    // on have been relaxed above.
    statements.push(...fkActionsAfterColumns);

    // The junction tables, from the full lists when the caller holds them:
    // the column diff above may have been handed the shared subset of a
    // localized collection, and a junction is not a column.
    statements.push(
      ...this.junctionLifecycle(
        tableName,
        // The declared lists, as the creating SQL reads its junctions from the declared fields.
        options?.junctionFields?.old ?? declaredOldFields,
        options?.junctionFields?.new ?? declaredNewFields,
        options?.targetTables
      )
    );

    return statements.join("\n--> statement-breakpoint\n");
  }

  /**
   * Check if a field definition has been modified
   */
  /**
   * Whether an edit changes the physical column, and therefore needs an ALTER.
   *
   * The column is compared through the descriptor rather than by listing the properties that
   * happen to affect it. A list is a claim about which properties matter, and it goes stale the
   * moment a new one is added: `dbType`, `precision`, `scale` and `options.format` all decide a
   * number's storage and none of them were listed, so changing a field to an exact decimal or
   * widening its precision produced no ALTER at all — the registry described a decimal while the
   * column stayed an integer, and every fractional write was still truncated.
   *
   * Asking the descriptor makes that class of omission impossible: whatever decides a column today
   * or later is, by construction, what this compares.
   *
   * `unique` and `index` are compared separately because they are not properties of the column's
   * shape. Two columns can be identical and differ in whether an index covers them.
   */
  /**
   * What a kept field's column becomes: the descriptor before and after, the type to write, and
   * whether the COLUMN changed, which is not the same question as whether the field did.
   */
  private columnChangeOf(
    oldField: FieldDefinition,
    field: FieldDefinition
  ): {
    before: ReturnType<typeof getColumnDescriptor>;
    described: ReturnType<typeof getColumnDescriptor>;
    type: string;
    columnChanged: boolean;
  } {
    // The descriptor decides the target column, the same answer the comparison above used to
    // decide there was a change at all. Asking a different renderer here is what let a field
    // be judged modified by one definition and then rewritten by another: this call used to
    // drop `options` and `validation`, so a number switched to `format: "float"` was detected
    // and then re-emitted as `integer`.
    const before = getColumnDescriptor(oldField, this.dialect, "collection");
    const described = getColumnDescriptor(field, this.dialect, "collection");
    const type =
      described?.dialectType ??
      this.mapFieldTypeToSQL(
        field.type,
        field.length,
        field.options,
        field.validation,
        field
      );

    // 🔴 Whether the COLUMN changed, which is not the same question as whether the FIELD did.
    //
    // `isFieldModified` also answers true for an index or a unique constraint, and neither is
    // a property of the column's shape. Rewriting the type for one of those is not a harmless
    // no-op: the type written here is the DESCRIPTOR's, and the descriptor does not yet agree
    // with the generator that created the column. Enabling an index on a Builder `select`
    // would move it from the unbounded `text` it was created as to `varchar(255)`, truncating
    // every stored value past 255 characters — for an edit that never touched its storage.
    // Nullability is deliberately NOT part of this. The descriptor derives `nullable` from
    // `required`, so including it would make a requiredness toggle claim the column's TYPE
    // changed and rewrite it — the same truncation the index case caused, reached through a
    // different edit. It is tracked on its own below, where it belongs.
    const columnChanged =
      !before || !described
        ? before !== described
        : before.dialectType !== described.dialectType ||
          before.kind !== described.kind ||
          before.name !== described.name;
    return { before, described, type, columnChanged };
  }

  /**
   * Whether the column moves between NOT NULL and nullable: the descriptor's answer, the one the
   * CREATE and a migration plan from. A relationship's column follows `required` like any other,
   * and a link turned optional must lose its NOT NULL as its foreign key moves to `SET NULL`,
   * which MySQL refuses beside NOT NULL and PostgreSQL accepts and fails on at the first delete.
   */
  private nullabilityChanged(
    oldField: FieldDefinition,
    newField: FieldDefinition
  ): boolean {
    const before = getColumnDescriptor(oldField, this.dialect, "collection");
    const after = getColumnDescriptor(newField, this.dialect, "collection");
    return (
      before !== null && after !== null && before.nullable !== after.nullable
    );
  }

  isFieldModified(
    oldField: FieldDefinition,
    newField: FieldDefinition
  ): boolean {
    if (oldField.unique !== newField.unique) return true;
    if (oldField.index !== newField.index) return true;

    const before = getColumnDescriptor(oldField, this.dialect, "collection");
    const after = getColumnDescriptor(newField, this.dialect, "collection");
    // One producing no column and the other producing one is itself a change of storage class.
    if (!before || !after) return before !== after;

    return (
      before.name !== after.name ||
      before.dialectType !== after.dialectType ||
      before.nullable !== after.nullable ||
      before.kind !== after.kind
    );
  }

  /**
   * What it takes to move a relationship's referential actions to the ones the
   * field now declares — nothing, when they already agree.
   *
   * Kept out of {@link isFieldModified} on purpose. That answers whether the
   * COLUMN changed, and its `true` drives a type rewrite; an action lives on
   * the constraint, not on the column, so folding it in would rewrite storage
   * for an edit that never touched any. `unique` and `index` were separated
   * from it for the same reason.
   *
   * Compared on the RESOLVED actions rather than the declared ones, because an
   * undeclared `onDelete` is derived from `required` — so making a field
   * required moves its delete behaviour from `set null` to `restrict` without
   * either definition mentioning `onDelete` at all.
   *
   * @throws NextlyError (validation, `FOREIGN_KEY_ACTION_UNSUPPORTED`) on
   *   SQLite, which cannot alter a constraint.
   */
  private referentialActionStatements(
    tableName: string,
    previousColumnName: string,
    columnName: string,
    oldField: FieldDefinition,
    newField: FieldDefinition,
    liveForeignKeys?: ReadonlyMap<string, readonly string[]>,
    targetTables?: CollectionTables,
    columnDefaults = true
  ): ReferentialActionChange {
    // Only a relationship that carries a key has actions to change: one stored as JSON, a
    // many-to-many, or one whose target has no table never had a constraint to replace.
    const keyTarget = relationshipKeyTarget(newField, targetTables);
    if (keyTarget === null) return NO_REFERENTIAL_ACTION_CHANGE;
    const target = keyTarget.slug;
    // A relationship keyed through its `relationTo` alone is one the admin made. One made before
    // such relationships carried keys has none, and an existing column is never given a key its
    // rows might break, so its actions move only where the live table shows its key. On SQLite
    // a keyed column is listed with no constraint names, so presence is the answer.
    if (
      target !== newField.options?.target &&
      liveForeignKeys?.has(previousColumnName) !== true
    ) {
      return NO_REFERENTIAL_ACTION_CHANGE;
    }

    // The PREVIOUS definition is read without being judged, and the new one is
    // judged. A combination the old creation path accepted — a required
    // relationship declaring `onUpdate: "set null"` — is a fact about what is
    // already stored, and refusing to READ it would make the collection
    // unfixable: the repair is an edit, and every edit visits every retained
    // relationship, so one legacy field would block unrelated changes to its
    // neighbours. What a save is asking FOR still has to be possible.
    const actionsOf = (f: FieldDefinition, refuse: boolean) => ({
      onDelete: this.mapOnDeleteAction(this.relationOnDelete(f, refuse)),
      onUpdate: this.mapOnUpdateAction(this.relationOnUpdate(f, refuse)),
    });
    // Judged only where this save TOUCHES the pairing. A field carried through
    // a save untouched is not being asked for — refusing it would make one
    // legacy relationship freeze every other field on its collection, since
    // this pass visits all of them. Requiredness counts as touching it: the
    // impossible pair is `set null` WITH `required`, so flipping either half
    // onto a declaration that was legal before is a save asking for it.
    const carriedUntouched =
      oldField.required === newField.required &&
      oldField.options?.onDelete === newField.options?.onDelete &&
      oldField.options?.onUpdate === newField.options?.onUpdate;
    const from = actionsOf(oldField, false);
    const to = actionsOf(newField, !carriedUntouched);
    if (from.onDelete === to.onDelete && from.onUpdate === to.onUpdate) {
      return NO_REFERENTIAL_ACTION_CHANGE;
    }

    // Narrowed once, into a local: the refusal below removes SQLite, and the
    // renderers take only the two dialects that can perform the change.
    const dialect = this.dialect;
    if (dialect === "sqlite") {
      // Refused by name, as a foreign-key drop and a unique constraint this
      // dialect cannot enforce already are. The only way to change an action
      // here is to rebuild the table, and doing that silently underneath a
      // save would take every index, trigger and view on it — and can fire
      // another table's cascade while the rebuild is in flight.
      throw NextlyError.validation({
        errors: [
          {
            path: `fields.${newField.name}`,
            code: "FOREIGN_KEY_ACTION_UNSUPPORTED",
            message:
              `"${newField.name}" cannot change what happens to it when the ` +
              `"${target}" it points at is deleted or its id changes: SQLite ` +
              `can only alter a link like this by rebuilding ${tableName}. ` +
              `Make the change on PostgreSQL or MySQL, or recreate the ` +
              `collection.`,
          },
        ],
        logContext: {
          tableName,
          field: newField.name,
          column: columnName,
          from,
          to,
        },
      });
    }

    const op = {
      type: "change_foreign_key_action",
      tableName,
      constraintName: this.relationshipKeyName(tableName, columnName),
      columnName,
      referencesTable: keyTarget.table,
      referencesColumn: "id",
      fromOnDelete: from.onDelete,
      fromOnUpdate: from.onUpdate,
      toOnDelete: to.onDelete,
      toOnUpdate: to.onUpdate,
    } as const;

    // WHICH constraint to remove is a fact about the live table, not one this
    // generator can derive. `fk_<table>_<column>` is only the name THIS service
    // creates: a key installed under another name is missed, and a column that
    // carries none at all — reachable by editing a scalar field into a
    // relationship, which alters the column and installs no constraint — makes
    // the drop fail and take the add down with it, because neither MySQL nor
    // this codebase's oldest supported PostgreSQL offers a guarded drop both
    // dialects spell the same way.
    //
    // An undefined map means the CALLER did not look, which leaves this
    // exactly as it behaved before anything was measured. An empty entry means
    // the caller looked and found nothing, which is a different answer and is
    // read as one: install the key, remove nothing.
    // Keyed on the column as the live table has it, which is the name BEFORE
    // this save: `foreignKeysByColumn` was read from the database, and a
    // rename in this same migration has not happened yet when it was. The key
    // is then installed under the name the new column takes, which also
    // converges a constraint an older path left named for the old column.
    const liveNames =
      liveForeignKeys === undefined
        ? [`fk_${tableName}_${previousColumnName}`]
        : (liveForeignKeys.get(previousColumnName) ?? []);

    // Statement by statement rather than as one joined string. What runs this
    // is `CollectionFileManager.runMigration`, which splits on
    // `--> statement-breakpoint` and never on `;`, and hands each chunk to a
    // driver whole — and the MySQL adapter sets `multipleStatements = false`,
    // so a chunk holding two statements is rejected rather than applied. Each
    // statement is still rendered by the shared template, so this path and
    // `migrate:create` cannot spell one differently.
    const statements = [
      ...liveNames.map(
        name => `${dropForeignKeySql(tableName, name, dialect)};`
      ),
      `${addForeignKeySql(op, dialect)};`,
    ];

    // WHERE these sit relative to the column work, which is the other half of
    // the same question. A `SET NULL` action cannot be installed on a `NOT
    // NULL` column, so a field turning optional must have its column relaxed
    // FIRST; a field turning required must lose the `SET NULL` key first,
    // before the column is tightened. MySQL makes getting this wrong
    // expensive: its DDL auto-commits, so the rejected half leaves the drop
    // already applied and the migration stopped part-way.
    //
    // One predicate covers both directions because the two never overlap:
    // `relationOnDelete` refuses `set null` on a required field, so an action
    // that IS `SET NULL` always accompanies a column that is, or is becoming,
    // nullable.
    const installsSetNull =
      to.onDelete === "SET NULL" || to.onUpdate === "SET NULL";

    // A column this key is about to allow nulls in must ACCEPT one, and
    // metadata is not evidence that it does. A database migrated before this
    // pass existed carries whatever `CREATE TABLE` gave the column and nothing
    // has moved it since — so an optional relationship can be sitting on a
    // NOT NULL column right now, both definitions agreeing it is optional and
    // the column pass therefore stating nothing. Installing `SET NULL` against
    // that is refused by MySQL after the drop has auto-committed, and accepted
    // by PostgreSQL until the first delete.
    //
    // Stated rather than inferred, and only where the column pass is not
    // already stating it: relaxing a column that already accepts nulls is a
    // no-op both dialects accept, so this costs an idempotent statement and
    // repairs the databases the old behaviour left behind.
    const columnPassStatesNullability = this.nullabilityChanged(
      oldField,
      newField
    );
    if (installsSetNull && !columnPassStatesNullability) {
      statements.unshift(
        this.relaxColumnForSetNull(
          tableName,
          columnName,
          newField,
          columnDefaults
        )
      );
    }

    return { statements, emitAfterColumnWork: installsSetNull };
  }

  /**
   * State that a relationship's column accepts nulls, in the dialect's own
   * spelling.
   *
   * MySQL restates the whole definition on `MODIFY`, so the type travels with
   * the nullability or it is lost. The type asked for is THIS generator's —
   * the one that created the column — rather than the descriptor's, for the
   * reason the column pass gives where it makes the same choice: the two do
   * not agree, and restating the descriptor's answer would rewrite a column
   * this edit never touched.
   */
  private relaxColumnForSetNull(
    tableName: string,
    columnName: string,
    field: FieldDefinition,
    columnDefaults = true
  ): string {
    if (this.dialect === "mysql") {
      // The type asked for is THIS generator's — the one that created the
      // column — rather than the descriptor's, for the reason the column pass
      // gives where it makes the same choice: the two do not agree, and the
      // descriptor's answer would rewrite a column this edit never touched.
      return this.modifyColumnSql(
        tableName,
        columnName,
        field,
        this.mapFieldTypeToSQL(
          field.type,
          field.length,
          field.options,
          field.validation,
          field
        ),
        columnDefaults
      );
    }
    return `ALTER TABLE ${this.quoteIdentifier(tableName)} ALTER COLUMN ${this.quoteIdentifier(columnName)} DROP NOT NULL;`;
  }

  /**
   * MySQL's `MODIFY COLUMN`, with everything the column carries.
   *
   * This dialect restates the WHOLE definition, so anything omitted here is
   * silently removed from the column: its nullability and the default the
   * create path emits from `field.default`. Written once because it was
   * written twice — the second copy relaxed a column for a `SET NULL` key and
   * dropped the relationship's configured default on the way past, for an edit
   * that never mentioned defaults.
   */
  private modifyColumnSql(
    tableName: string,
    columnName: string,
    field: FieldDefinition,
    type: string,
    columnDefaults = true
  ): string {
    const nullability = field.required ? " NOT NULL" : " NULL";
    const defaultClause =
      columnDefaults && field.default !== undefined && field.default !== null
        ? ` DEFAULT ${this.formatDefaultValue(field.default, field.type)}`
        : "";
    return `ALTER TABLE ${this.quoteIdentifier(tableName)} MODIFY COLUMN ${this.quoteIdentifier(columnName)} ${type}${nullability}${defaultClause};`;
  }

  /**
   * Phase D (Option 2) — structural rename detection.
   *
   * Pairs a removed field with an added field if and only if:
   *   1. There is exactly ONE removed field (in oldFields, not in newFields)
   *   2. AND exactly ONE added field (in newFields, not in oldFields)
   *   3. AND their types are compatible (same `type`, and for relations
   *      same target + relationType)
   *
   * This is the SAFE heuristic: zero ambiguity. If the user renames
   * multiple fields in a single save, the heuristic bails out and the
   * caller falls back to ADD+DROP. A console.warn surfaces the data-
   * loss risk so the user knows to rename one field at a time, OR an
   * admin-UI confirmation prompt can be added later (tracked as a
   * Phase D follow-up).
   *
   * Why not the more aggressive multi-pair scoring described in the
   * design doc: ambiguous pairings can silently rename to the wrong
   * column. The cost of that bug exceeds the cost of asking the user
   * to make smaller saves. We can soften this with an admin-UI
   * confirmation later if friction is real.
   */
  detectFieldRename(
    oldFields: FieldDefinition[],
    newFields: FieldDefinition[]
  ): { from: FieldDefinition; to: FieldDefinition } | null {
    const pair = this.fieldRenameCandidate(oldFields, newFields);
    // A change sent with answers that called this pair a drop and an add renames nothing: every
    // step of it asks here, so none of them takes the pair for a rename.
    return pair !== null && declinedRename(pair) ? null : pair;
  }

  /** The column a field is stored in on its entity's row, or none for one that has no column. */
  columnNameOf(field: FieldDefinition): string | undefined {
    return fieldProducesColumn(field) ? toSnakeCase(field.name) : undefined;
  }

  /**
   * Where a field of the entity on `tableName` is stored, as a key two fields share only when one
   * place holds both: its column, or the junction table a many-to-many's links live in (two
   * fields naming one `junctionTable` share it). None for a field with neither. What a
   * `drop_and_add` answer is refused for when both fields of its pair share one
   * (`refuseUnansweredRename`): the change would keep the place, and what is in it, as it was.
   */
  storageNameOf(tableName: string, field: FieldDefinition): string | undefined {
    if (usesJunctionTable(field)) {
      return `junction:${this.junctionShape(tableName, field).table}`;
    }
    const column = this.columnNameOf(field);
    return column === undefined ? undefined : `column:${column}`;
  }

  /**
   * Refuse, before anything is written, a `rename` answer for a shared field renamed into a
   * translated one, while the entity stays translated or as this change turns translation on.
   * The main table drops the shared column and the companion adds the translated one empty: only a
   * field translated before the change carries its values onto the companion, and turning
   * translation on seeds a translated column only from a main column of the same name. So the
   * rename would lose the values it asked to keep. Renamed first and made translated in a second
   * change, or answered `drop_and_add`, it passes.
   */
  refuseRenameJoiningTranslation(
    entity: string,
    candidates: readonly { from: FieldDefinition; to: FieldDefinition }[],
    localized: { was: boolean; is: boolean }
  ): void {
    if (!localized.is) return;
    const joining = candidates.find(
      pair =>
        this.columnNameOf(pair.from) !== undefined &&
        !isFieldLocalized(pair.from, true) &&
        isFieldLocalized(pair.to, true) &&
        answeredRename(pair)
    );
    if (!joining) return;
    const from = joining.from.name;
    const to = joining.to.name;
    throw NextlyError.validation({
      errors: [
        {
          path: "renames",
          code: "FIELD_RENAME_JOINS_TRANSLATION",
          message: `${entity}: "${from}" is shared and "${to}" is translated, and a field can't be renamed and made translated in one change without leaving its values behind. Rename "${from}" to "${to}" first and make it translated in a second change, or answer "drop_and_add".`,
        },
      ],
      logContext: { reason: "field-rename-joins-translation", from, to },
    });
  }

  /**
   * Every pair a change could be renaming, whatever it answered about each: a column's, over all
   * the fields and over the shared and the translated fields apart (a localized entity plans each
   * on its own table, where one may pair though the whole list does not), a many-to-many's and a
   * field group's. What a road that takes answers asks an answer for (`refuseUnansweredRename`).
   */
  renameCandidatesOf(
    oldFields: FieldDefinition[],
    newFields: FieldDefinition[],
    /** Whether the entity stores per language before and after the change. */
    localized: { was: boolean; is: boolean } = { was: false, is: false }
  ): { from: FieldDefinition; to: FieldDefinition }[] {
    // Classified as storage plans each field (`isFieldLocalized`): an explicit flag, else the
    // type's default on an entity that stores per language.
    const translated = (
      fields: FieldDefinition[],
      entityLocalized: boolean,
      yes: boolean
    ) =>
      fields.filter(field => isFieldLocalized(field, entityLocalized) === yes);
    const found = [
      this.fieldRenameCandidate(oldFields, newFields),
      this.fieldRenameCandidate(
        translated(oldFields, localized.was, false),
        translated(newFields, localized.is, false)
      ),
      this.fieldRenameCandidate(
        translated(oldFields, localized.was, true),
        translated(newFields, localized.is, true)
      ),
      this.junctionRenameCandidate(oldFields, newFields),
      this.fieldGroupRenameCandidate(oldFields, newFields),
    ].filter(
      (pair): pair is { from: FieldDefinition; to: FieldDefinition } =>
        pair !== null
    );
    // Once each: the populations agree on a pair they both see.
    return found.filter(
      (pair, i) =>
        found.findIndex(
          other =>
            other.from.name === pair.from.name && other.to.name === pair.to.name
        ) === i
    );
  }

  /**
   * The translated field among `candidates` (`renameCandidatesOf`) that the running change
   * answered `drop_and_add` for, by name, or none: what the translated-field preflight is told
   * the request chose to drop (`archiveFieldsLeavingTranslation`'s `droppedByAnswer`). A shared
   * field's pair is none of its business, so a change answering one still has every translated
   * field it removes asked about. Translated as storage planned it before the change.
   */
  translatedFieldDroppedByAnswer(
    candidates: readonly { from: FieldDefinition; to: FieldDefinition }[],
    wasLocalized: boolean
  ): string | undefined {
    return candidates.find(
      pair =>
        this.columnNameOf(pair.from) !== undefined &&
        isFieldLocalized(pair.from, wasLocalized) &&
        declinedRename(pair)
    )?.from.name;
  }

  /**
   * The one leaving and one arriving field of a compatible type a change could be renaming, or
   * none, whatever the change answered about it: what a road that takes answers asks for an
   * answer to (`refuseUnansweredRename`). `detectFieldRename` is this less a pair answered
   * `drop_and_add`.
   */
  fieldRenameCandidate(
    oldFields: FieldDefinition[],
    newFields: FieldDefinition[]
  ): { from: FieldDefinition; to: FieldDefinition } | null {
    // Paired over the fields whose columns sit on the row (`fieldsStoredOnRow`), as the alter
    // reads them: a field renamed inside a group with no name renames a column of this row, and
    // every caller (the alter, the save's preconditions, the retry after a part-made rename) asks
    // here, so they agree on it. Over the declared lists the unnamed group matched itself and hid it.
    const { oldOnly, newOnly } = renameCandidates(
      fieldsStoredOnRow(oldFields),
      fieldsStoredOnRow(newFields)
    );

    if (oldOnly.length === 0 || newOnly.length === 0) {
      // Pure add or pure drop — not a rename candidate.
      return null;
    }

    if (oldOnly.length > 1 || newOnly.length > 1) {
      consoleLogger.warn(
        `[Nextly schema] Detected ${oldOnly.length} removed and ` +
          `${newOnly.length} added field(s) in the same save on this ` +
          `collection. Skipping rename detection (ambiguous) — emitting ` +
          `DROP/ADD which loses any data in the removed columns. To ` +
          `rename safely, edit and save one field at a time. Removed: [` +
          oldOnly.map(f => f.name).join(", ") +
          `]. Added: [` +
          newOnly.map(f => f.name).join(", ") +
          `].`
      );
      return null;
    }

    const from = oldOnly[0];
    const to = newOnly[0];

    // A pair with no parent column on either side is not a column rename and
    // not a data loss: the junction and field-group detectors decide it, so
    // there is nothing to warn about here.
    if (!fieldProducesColumn(from) && !fieldProducesColumn(to)) return null;

    if (!this.areFieldTypesCompatible(from, to)) {
      consoleLogger.warn(
        `[Nextly schema] Field "${from.name}" was removed and ` +
          `"${to.name}" was added in the same save, but their types ` +
          `(${from.type} vs ${to.type}) are not compatible. Treating ` +
          `as DROP "${from.name}" + ADD "${to.name}" — existing data ` +
          `in "${from.name}" will be lost. If this was intended as a ` +
          `type-changing rename, do it in two steps: first rename ` +
          `without changing type, then change the type.`
      );
      return null;
    }

    return { from, to };
  }

  /**
   * The many-to-many rename {@link detectFieldRename} cannot see.
   *
   * That detector renames COLUMNS, and a many-to-many field has none: its
   * links live in a junction table whose generated name embeds the field's
   * name. Left to the add/drop loops, a rename creates a fresh, empty junction
   * for the new name and drops the old one with every link in it. Paired the
   * way a column rename is — exactly one removed and one added junction-backed
   * field, pointing at the same target under the same relation kind — and
   * carried as a table rename, which keeps the links.
   *
   * Only the junction-backed fields among the candidates take part, so a
   * rename saved alongside other edits is still a rename for THIS field. More
   * than one in a single save cannot be paired reliably — a wrong pairing
   * hands one field the other's links — and is refused by name, as a
   * field-group rename is: the author renames one many-to-many per save.
   */
  detectJunctionRename(
    oldFields: FieldDefinition[],
    newFields: FieldDefinition[]
  ): { from: FieldDefinition; to: FieldDefinition } | null {
    const pair = this.junctionRenameCandidate(oldFields, newFields);
    // A pair a change answered as a drop and an add moves no links (`declinedRename`).
    return pair !== null && declinedRename(pair) ? null : pair;
  }

  /** The many-to-many pair a change could be renaming, whatever it answered about it. */
  junctionRenameCandidate(
    oldFields: FieldDefinition[],
    newFields: FieldDefinition[]
  ): { from: FieldDefinition; to: FieldDefinition } | null {
    const { oldOnly, newOnly } = renameCandidates(
      oldFields,
      newFields,
      usesJunctionTable
    );
    // Only a removed and an added field pointing at the same target under the
    // same relation kind can be one field renamed: the old links could not be
    // the new field's otherwise, and that pair is a remove and an add. A
    // batch that removes two and adds one unrelated one has no pair at all
    // and is not ambiguous — it is two drops and a create.
    const pairs = oldOnly.flatMap(from =>
      newOnly
        .filter(to => this.sameRelationTarget(from, to))
        .map(to => ({ from, to }))
    );
    return onlyRename(pairs, {
      code: "MANY_TO_MANY_RENAME_AMBIGUOUS",
      what: "many-to-many fields",
      moves: "the field's links to the new name",
      one: "many-to-many field",
    });
  }

  /**
   * The field-group rename {@link detectFieldRename} cannot see.
   *
   * That detector requires both sides to produce a parent column, so a renamed
   * field-group field returns null there and the add/drop loops skip both
   * sides — emitting no migration at all. But a field group's instances are
   * keyed by the FIELD NAME in the group's own table, so the rename is real:
   * it migrates `_parent_field` instead of renaming a column.
   *
   * Only the field-group fields among the renamed candidates participate: a
   * rename saved alongside other edits — adding a text field, dropping
   * another — is still a rename for THIS field, and those other fields keep
   * their own add/drop paths. Pairing needs the same slugs under the same
   * cardinality, so this is a pure rename and not a remove-one-group-add-
   * another edit in disguise.
   *
   * More than one renamed field group in a single save cannot be paired
   * reliably — a wrong old-to-new mapping migrates the wrong rows — and is
   * refused outright rather than silently orphaning data: the author renames
   * one field group at a time.
   */
  detectFieldGroupAssociationRename(
    oldFields: FieldDefinition[],
    newFields: FieldDefinition[]
  ): { from: FieldDefinition; to: FieldDefinition } | null {
    const pair = this.fieldGroupRenameCandidate(oldFields, newFields);
    // A pair a change answered as a drop and an add moves no rows (`declinedRename`).
    return pair !== null && declinedRename(pair) ? null : pair;
  }

  /** The field-group pair a change could be renaming, whatever it answered about it. */
  fieldGroupRenameCandidate(
    oldFields: FieldDefinition[],
    newFields: FieldDefinition[]
  ): { from: FieldDefinition; to: FieldDefinition } | null {
    // The pairs that may be one field renamed (`fieldGroupRenamePairs`), which `migrate:create`
    // asks about too: incompatible combinations never count toward the refusal below.
    return onlyRename(fieldGroupRenamePairs(oldFields, newFields), {
      code: "FIELD_GROUP_RENAME_AMBIGUOUS",
      what: "field groups",
      moves: "the group's existing rows to the new field name",
      one: "field group",
    });
  }

  /**
   * Are two field definitions compatible enough that renaming one to
   * the other preserves data semantics?
   *
   * Strict by design: same type, and for relations same target +
   * relationType. Length differences are allowed for text/varchar
   * since a column rename doesn't touch the size constraint. Required/
   * unique/index differences are allowed (those are independent
   * attribute changes the user can adjust on either side of a rename).
   */
  private areFieldTypesCompatible(
    a: FieldDefinition,
    b: FieldDefinition
  ): boolean {
    if (a.type !== b.type) return false;
    // A field that occupies no parent column has nothing to rename: emitting
    // RENAME COLUMN here targets a name the table never had, and every
    // supported dialect rejects the save. Renaming a field group is a change
    // of the association key on its own data table — a separate operation
    // this generator does not attempt; the add/drop loops below handle the
    // schema side. This covers the junction case too: a many-to-many's links
    // live in its junction table, which produces no parent column either.
    if (!fieldProducesColumn(a) || !fieldProducesColumn(b)) {
      return false;
    }
    if (a.type === "relationship") {
      return this.sameRelationTarget(a, b);
    }
    return true;
  }

  /**
   * Whether two relationship definitions point at the same target under the
   * same relation kind — the only relations a rename preserves.
   */
  private sameRelationTarget(a: FieldDefinition, b: FieldDefinition): boolean {
    // The one rule, which the save's preview asks too (`legacy-preview/translate`).
    return sameRelationTarget(a, b);
  }

  /**
   * Generate DROP TABLE migration SQL
   */
  /**
   * The indexes and foreign keys a table WILL carry once its creation migration has run.
   *
   * A collection saved but not yet deployed has a registry record and no table. Reading the
   * absent table reports no attachments, and an edit made in that window then emits a bare
   * `DROP COLUMN` — which is correct against nothing and wrong against what the deployment
   * actually produces, because the create artefact runs first and installs the index and the
   * constraint the drop then trips over.
   *
   * Answered by the class that emits the CREATE, so what is predicted here and what is written
   * there cannot describe different tables.
   */
  plannedAttachments(
    tableName: string,
    fields: FieldDefinition[],
    // The tables the create keys each relationship to, so the keys predicted are the ones it writes.
    targetTables?: CollectionTables
  ): {
    indexNames: Set<string>;
    indexColumns: Map<string, string[]>;
    uniqueColumns: Map<string, string | null>;
    foreignKeysByColumn: Map<string, string[]>;
  } {
    const indexNames = new Set<string>();
    // Each predicted index on the one column it is named for, as the create emits it.
    const indexColumns = new Map<string, string[]>();
    // The key and the system slug index are unique on every generated table, and no field's
    // Unique toggle drops either.
    const uniqueColumns = new Map<string, string | null>([
      ["id", null],
      ["slug", null],
    ]);
    const foreignKeysByColumn = new Map<string, string[]>();
    // The system indexes every generated table carries, named as `generateMigrationSQL` names
    // them, so a system column removed by an edit is not treated as unindexed.
    for (const column of ["slug", "created_at", "created_by"]) {
      indexNames.add(indexNameForColumn(tableName, column));
      indexColumns.set(indexNameForColumn(tableName, column), [column]);
    }
    // The fields whose columns sit on the row, those inside a group with no name among them
    // (`fieldsStoredOnRow`): the creating SQL indexes and keys them as it does the rest.
    for (const field of fieldsStoredOnRow(fields)) {
      if (!fieldProducesColumn(field)) continue;
      const column = toSnakeCase(field.name);
      // Asked through the statement builder, not through `columnIsIndexed` alone. Wanting an
      // index and being able to have one are different questions: MySQL cannot index a JSON
      // column, so the create emits nothing for one. Predicting it anyway makes a later edit
      // drop an index that was never installed, which on MySQL aborts the whole migration.
      if (
        this.columnIsIndexed(field) &&
        this.createIndexSql(tableName, column, this.newColumnType(field)) !==
          null
      ) {
        indexNames.add(indexNameForColumn(tableName, column));
        indexColumns.set(indexNameForColumn(tableName, column), [column]);
      }
      // The UNIQUE index is a separate object from the plain one and is emitted under its own
      // rule, so it has to be predicted through that rule rather than inferred from this one.
      const uniqueName = this.plannedUniqueIndexName(tableName, field);
      if (uniqueName !== null) {
        indexNames.add(uniqueName);
        indexColumns.set(uniqueName, [column]);
        uniqueColumns.set(column, uniqueName);
      }
      // Predicted from the description the create emits the key from, so a relationship holding a
      // list, which the create gives no key, is not predicted one a later edit would drop.
      const fk = this.relationshipForeignKey(
        tableName,
        field,
        false,
        targetTables
      );
      if (fk !== null) {
        foreignKeysByColumn.set(column, [fk.name]);
      }
    }
    return { indexNames, indexColumns, uniqueColumns, foreignKeysByColumn };
  }

  /**
   * The type each column WILL have once this table's creation migration has run.
   *
   * The companion to `plannedAttachments`, and it exists for the same reason: a collection saved
   * but not yet deployed has a registry record and no table, and the two artefacts replay in
   * order. An edit made in that window is generated against a table the create is about to build,
   * so what it believes about the columns has to be what the create will write.
   *
   * Only MySQL's `MODIFY` consults it, and only to restate a column it is not otherwise changing.
   * Reporting nothing here sends that restate to the legacy renderer, which now disagrees with the
   * create: a float field is created `double` and the follow-up migration would `MODIFY` it to
   * `decimal(10,2)`, narrowing and rounding a column the deployment had just built — from two
   * artefacts that are individually correct and wrong in sequence.
   *
   * Answered by the class that emits the CREATE, so a prediction and the statement it predicts
   * cannot describe different columns.
   */
  plannedColumnTypes(fields: FieldDefinition[]): Map<string, string> {
    const types = new Map<string, string>();
    // Every column of the row, those of the fields inside a group with no name among them
    // (`fieldsStoredOnRow`), as the creating SQL makes them.
    for (const field of fieldsStoredOnRow(fields)) {
      if (!fieldProducesColumn(field)) continue;
      types.set(toSnakeCase(field.name), this.newColumnType(field));
    }
    return types;
  }

  generateDropTableMigration(
    collectionName: string,
    tableName: string,
    fields: FieldDefinition[] = [],
    keeps?: ReadonlySet<string>
  ): {
    migrationSQL: string;
    migrationFileName: string;
  } {
    return this.generateDropTablesMigration(
      [{ collectionName, tableName, fields }],
      keeps
    );
  }

  /**
   * One migration dropping every table of the collections deleted in one
   * operation, in the order given: the order their own keys allow.
   *
   * Every member's many-to-many junctions come first. A junction holds keys
   * to both of its tables, so while one stands MySQL drops neither, and
   * SQLite neither while it holds a link; with all of them gone, only the
   * members' own keys tie one table to another, and the order given respects
   * those. One file rather than one per collection, so the sequence a
   * database receives when the file is applied is the sequence development
   * ran, whatever order files are read in.
   *
   * A translations or junction table in `keeps` is used by something that
   * stays, and the file does not name it.
   */
  generateDropTablesMigration(
    collections: ReadonlyArray<{
      collectionName: string;
      tableName: string;
      fields?: readonly FieldDefinition[];
    }>,
    keeps: ReadonlySet<string> = new Set()
  ): {
    migrationSQL: string;
    migrationFileName: string;
  } {
    // The collections' own many-to-many junctions. Only their own fields are
    // known here; a junction another collection's field points at one of
    // these tables through is that collection's, and stays until its field
    // goes. Named by `junctionTablesOf`, the list the check before a delete
    // reads, so both name the same tables.
    const junctions = collections.flatMap(collection =>
      junctionTablesOf(collection.tableName, collection.fields ?? [])
        .filter(junction => !keeps.has(junction))
        .map(
          junction => `DROP TABLE IF EXISTS ${this.quoteIdentifier(junction)};`
        )
    );

    const tables = collections.flatMap(({ tableName }) => [
      // The localized companion is excluded from the schema pipeline, so
      // nothing else in a replayed migration would remove it. It carries an
      // FK to `<main>.id` and therefore has to be dropped BEFORE the main
      // table. IF EXISTS keeps this a no-op for collections that were never
      // localized, and for the API delete path that already tore it down
      // in-process.
      ...(keeps.has(`${tableName}_locales`)
        ? []
        : [
            `DROP TABLE IF EXISTS ${this.quoteIdentifier(`${tableName}_locales`)};`,
          ]),
      // SQLite doesn't support CASCADE on DROP TABLE
      this.dialect === "sqlite"
        ? `DROP TABLE IF EXISTS ${this.quoteIdentifier(tableName)};`
        : `DROP TABLE IF EXISTS ${this.quoteIdentifier(tableName)} CASCADE;`,
    ]);

    const names = collections.map(collection => collection.collectionName);
    // One statement per breakpoint, as every other file this service writes:
    // the runner splits on the breakpoint line, and MySQL refuses several
    // statements sent as one.
    const migrationSQL = `${dropFileHeader(names)}\n${[
      ...junctions,
      ...tables,
    ].join("\n--> statement-breakpoint\n")}`;

    return {
      migrationSQL,
      migrationFileName: `${Date.now()}_drop_${dropFileLabel(names)}.sql`,
    };
  }

  /**
   * Generate junction table SQL for many-to-many relationships
   */
  generateJunctionTable(
    sourceTableName: string,
    field: FieldDefinition,
    targetTables?: CollectionTables
  ): string {
    const j = this.junctionShape(sourceTableName, field, targetTables);
    const q = (name: string) => this.quoteIdentifier(name);
    const idType = this.dialect === "mysql" ? "varchar(36)" : "text";

    // Use dialect-specific timestamp default
    let timestampDefault = "";
    if (this.dialect === "sqlite") {
      timestampDefault = "integer DEFAULT (strftime('%s', 'now')) NOT NULL";
    } else if (this.dialect === "mysql") {
      timestampDefault = "timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL";
    } else {
      timestampDefault = "timestamp DEFAULT now() NOT NULL";
    }

    // The result is split on `--> statement-breakpoint` and each part executed
    // as one statement, so every part must be a complete, standalone statement:
    // one CREATE TABLE (closed by its own `);`), then the two CREATE INDEX
    // statements. The UNIQUE pair constraint belongs inside the CREATE TABLE
    // body only; it must not appear again as a trailing fragment (a bare
    // `CONSTRAINT ... );` is not valid SQL on any dialect).
    // The same rule the edit path applies, at the point the columns are
    // declared NOT NULL: a junction created with `set null` could never have
    // enforced it, and would meet the refusal on its first action edit.
    this.refuseJunctionSetNull(field, j);
    const table = `-- Junction table for many-to-many: ${j.sourceCollection}.${field.name} -> ${j.targetCollection}
CREATE TABLE IF NOT EXISTS ${q(j.table)} (
  ${q("id")} ${idType} PRIMARY KEY NOT NULL,
  ${q(j.sourceColumn)} ${idType} NOT NULL,
  ${q(j.targetColumn)} ${idType} NOT NULL,
  ${q("created_at")} ${timestampDefault},
  CONSTRAINT ${q(j.fkSource)} FOREIGN KEY (${q(j.sourceColumn)}) REFERENCES ${q(j.sourceTable)}(${q("id")}) ON DELETE ${j.onDelete} ON UPDATE ${j.onUpdate},
  CONSTRAINT ${q(j.fkTarget)} FOREIGN KEY (${q(j.targetColumn)}) REFERENCES ${q(j.targetTable)}(${q("id")}) ON DELETE ${j.onDelete} ON UPDATE ${j.onUpdate},
  CONSTRAINT ${q(j.uqPair)} UNIQUE (${q(j.sourceColumn)}, ${q(j.targetColumn)})`;
    // MySQL commits each schema statement alone and has no `IF NOT EXISTS` on
    // CREATE INDEX, so a junction created by one statement and indexed by two
    // more could be left half-built, and the next run would stop at the first
    // index's name. There the indexes are declared inside the table, so the
    // junction lands whole and a repeated run passes over it.
    if (this.dialect === "mysql") {
      return `${table},
  INDEX ${q(j.idxSource)} (${q(j.sourceColumn)}),
  INDEX ${q(j.idxTarget)} (${q(j.targetColumn)})
);`;
    }
    return `${table}
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ${q(j.idxSource)} ON ${q(j.table)}(${q(j.sourceColumn)});
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ${q(j.idxTarget)} ON ${q(j.table)}(${q(j.targetColumn)});`;
  }

  /**
   * Everything a many-to-many field's junction is made of, by name: the table,
   * its two link columns, the two foreign keys, the unique pair and the two
   * indexes, plus the referential actions. The CREATE renders from this and so
   * does the RENAME, so the names one writes are the names the other moves.
   */
  junctionShape(
    sourceTableName: string,
    field: FieldDefinition,
    targetTables?: CollectionTables
  ): JunctionShape {
    const table = this.junctionTableNameFor(sourceTableName, field);
    const targetCollection = field.options?.target ?? "";
    // Extract collection name from table name (remove dc_ prefix)
    const sourceCollection = sourceTableName.replace("dc_", "");
    // The link columns every read and write of the junction's rows asks for,
    // from the one place that names them.
    const { sourceColumn, targetColumn } = junctionLinkColumnsOf(
      sourceTableName,
      targetCollection
    );
    return {
      table,
      sourceCollection,
      targetCollection,
      sourceTable: sourceTableName,
      // The table the target is stored in, which a renamed target kept (see `targetTableOf`). The
      // junction's own name and columns stay spelled from the slug, as its reads and writes spell them.
      targetTable: this.targetTableOf(targetCollection, targetTables),
      sourceColumn,
      targetColumn,
      fkSource: `fk_${table}_${sourceCollection}`,
      fkTarget: `fk_${table}_${targetCollection}`,
      uqPair: `uq_${table}_pair`,
      idxSource: `idx_${table}_${sourceCollection}`,
      idxTarget: `idx_${table}_${targetCollection}`,
      onDelete: this.mapOnDeleteAction(field.options?.onDelete || "cascade"),
      onUpdate: this.mapOnUpdateAction(field.options?.onUpdate || "no action"),
    };
  }

  /**
   * The statements that carry a junction from one shape to another: the table
   * rename, then every attachment whose generated name embedded the old table
   * name. Left as they were, those names would still be taken when a later
   * many-to-many field reuses the old field name and CREATE spells the same
   * ones: MySQL refuses the duplicate foreign-key symbol, and PostgreSQL and
   * SQLite let `CREATE INDEX IF NOT EXISTS` find the index on THIS table and
   * leave the new junction unindexed. Each dialect renames what it can rename
   * and rebuilds what it cannot, and a foreign key whose referential actions
   * the same save edited is rebuilt rather than renamed, so the database
   * carries the actions the registry records; SQLite cannot touch a table's
   * constraints and does not need to, since its constraint names are not
   * shared across tables. Nothing is emitted for a name that did not change.
   */
  renameJunctionStatements(from: JunctionShape, to: JunctionShape): string[] {
    const q = (name: string) => this.quoteIdentifier(name);
    const out: string[] = [];
    if (from.table !== to.table) {
      // RENAME TO is spelled the same on PostgreSQL, MySQL and SQLite.
      out.push(`ALTER TABLE ${q(from.table)} RENAME TO ${q(to.table)};`);
    }
    out.push(...this.renameJunctionIndexes(from, to));
    out.push(...this.renameJunctionConstraints(from, to));
    return out;
  }

  /** The index half of {@link renameJunctionStatements}, per dialect. */
  private renameJunctionIndexes(
    from: JunctionShape,
    to: JunctionShape
  ): string[] {
    const q = (name: string) => this.quoteIdentifier(name);
    const out: string[] = [];
    const indexes: Array<[string, string, string]> = [
      [from.idxSource, to.idxSource, to.sourceColumn],
      [from.idxTarget, to.idxTarget, to.targetColumn],
    ];
    for (const [was, is, column] of indexes) {
      if (was === is) continue;
      if (this.dialect === "postgresql") {
        out.push(`ALTER INDEX ${q(was)} RENAME TO ${q(is)};`);
      } else if (this.dialect === "mysql") {
        out.push(
          `ALTER TABLE ${q(to.table)} RENAME INDEX ${q(was)} TO ${q(is)};`
        );
      } else {
        // SQLite cannot rename an index; an index is cheap to rebuild.
        out.push(
          `DROP INDEX IF EXISTS ${q(was)};`,
          `CREATE INDEX IF NOT EXISTS ${q(is)} ON ${q(to.table)}(${q(column)});`
        );
      }
    }
    return out;
  }

  /**
   * The constraint half of {@link renameJunctionStatements}. PostgreSQL
   * renames a constraint in place; MySQL renames the unique pair as the
   * index it is; SQLite's constraint names are not shared across tables, so
   * a new junction may spell the old ones freely. The foreign keys are
   * {@link renameJunctionForeignKeys}'.
   */
  private renameJunctionConstraints(
    from: JunctionShape,
    to: JunctionShape
  ): string[] {
    if (this.dialect === "sqlite") return [];
    const q = (name: string) => this.quoteIdentifier(name);
    const out: string[] = [];
    if (from.uqPair !== to.uqPair) {
      const verb =
        this.dialect === "postgresql" ? "RENAME CONSTRAINT" : "RENAME INDEX";
      out.push(
        `ALTER TABLE ${q(to.table)} ${verb} ${q(from.uqPair)} TO ${q(to.uqPair)};`
      );
    }
    return [...out, ...this.renameJunctionForeignKeys(from, to)];
  }

  /**
   * The two foreign keys, carried to their new names and their new
   * referential actions. A foreign key is renamed in place only where the
   * dialect can rename one AND the save left its actions alone: PostgreSQL
   * can, MySQL cannot. Otherwise it is dropped and declared again under the
   * new name with the NEW actions — a rename would keep the old actions in
   * the database while the registry recorded the new, and a later delete
   * would cascade, or be refused, against the saved schema. That holds when
   * the name did not change at all (the author named the junction, so the
   * table and its constraints keep their names across the field rename):
   * the constraint is still rebuilt, under the same name, as two statements
   * — a drop and an add of one name in a single ALTER is MySQL's open bug
   * #68286 (error 1826), and on PostgreSQL it would rest on the order the
   * server runs its subcommands in, which nothing here can test. Two names
   * cannot clash, so PostgreSQL rebuilds those in the one statement it
   * accepts; MySQL still takes two, since one statement is documented as
   * supported only under `ALGORITHM=INPLACE`, which adding a foreign key
   * cannot use while `foreign_key_checks` is on. SQLite cannot alter a
   * constraint at all, so edited actions do not reach a SQLite junction
   * without the table rebuild the Builder does not perform; nothing is
   * emitted there, as nothing is for any SQLite constraint. An edit to the
   * actions of a field that was NOT renamed is not a rename and is not
   * handled here, on any dialect — the column diff has never emitted one
   * for a relationship either.
   */
  private renameJunctionForeignKeys(
    from: JunctionShape,
    to: JunctionShape
  ): string[] {
    const q = (name: string) => this.quoteIdentifier(name);
    const actionsChanged =
      from.onDelete !== to.onDelete || from.onUpdate !== to.onUpdate;
    const foreignKeys: Array<[string, string, string, string]> = [
      [from.fkSource, to.fkSource, to.sourceColumn, to.sourceTable],
      [from.fkTarget, to.fkTarget, to.targetColumn, to.targetTable],
    ];
    const out: string[] = [];
    for (const [was, is, column, references] of foreignKeys) {
      if (was === is && !actionsChanged) continue;
      const declare = `ADD CONSTRAINT ${q(is)} FOREIGN KEY (${q(column)}) REFERENCES ${q(references)}(${q("id")}) ON DELETE ${to.onDelete} ON UPDATE ${to.onUpdate}`;
      const drop =
        this.dialect === "mysql" ? "DROP FOREIGN KEY" : "DROP CONSTRAINT";
      if (this.dialect === "mysql" || was === is) {
        out.push(
          `ALTER TABLE ${q(to.table)} ${drop} ${q(was)};`,
          `ALTER TABLE ${q(to.table)} ${declare};`
        );
      } else if (actionsChanged) {
        out.push(
          `ALTER TABLE ${q(to.table)} DROP CONSTRAINT ${q(was)}, ${declare};`
        );
      } else {
        out.push(
          `ALTER TABLE ${q(to.table)} RENAME CONSTRAINT ${q(was)} TO ${q(is)};`
        );
      }
    }
    return out;
  }

  /**
   * What a save does to its many-to-many junction tables, decided per TABLE:
   * a table, not a field, is what the database holds. A table the save no
   * longer names is dropped; a table it newly names is created; a name reused
   * for another relation is dropped and created again, since `CREATE TABLE IF
   * NOT EXISTS` would keep the old columns; and a field that keeps its
   * relation while its table's name changes — renamed, or its `junctionTable`
   * edited — carries the table, links and all, to the new name. Drops run
   * first, so a name is free before anything is created under it. Decided on
   * the FULL field lists, because a junction is not a column and the
   * localization split that hands the column diff its shared subset has
   * nothing to say about it — the create path builds junctions from every
   * field for the same reason.
   *
   * A table in `usedElsewhere` holds another entity's links too, so it is
   * neither dropped nor made here: it stands, and stays, for that entity.
   */
  junctionLifecycle(
    tableName: string,
    oldFields: FieldDefinition[],
    newFields: FieldDefinition[],
    targetTables?: CollectionTables,
    usedElsewhere: ReadonlySet<string> = targetTables?.usedElsewhere ??
      new Set()
  ): string[] {
    const before = this.junctionTables(tableName, oldFields, targetTables);
    const after = this.junctionTables(tableName, newFields, targetTables);
    const carries = this.junctionCarries(
      tableName,
      oldFields,
      newFields,
      targetTables
    );
    this.refuseJunctionMoves(carries, before, after);
    this.refuseMovingUsedElsewhere(
      carries,
      usedElsewhere,
      targetTables?.usedElsewhereBy
    );
    const moved = carries.filter(({ from, to }) => from.table !== to.table);
    return [
      ...this.junctionDrops(
        before,
        after,
        new Set([...moved.map(m => m.from.table), ...usedElsewhere])
      ),
      ...carries.flatMap(({ from, to }) =>
        this.renameJunctionStatements(from, to)
      ),
      ...this.junctionActionChanges(
        tableName,
        oldFields,
        newFields,
        targetTables
      ),
      ...this.junctionCreates(
        tableName,
        before,
        after,
        new Set([...moved.map(m => m.to.table), ...usedElsewhere]),
        targetTables
      ),
    ];
  }

  /**
   * The junctions that stayed exactly where they were and changed only what
   * they do when a row they point at is deleted or its key updated.
   *
   * The carry path above redeclares a junction's constraints on the way to a
   * new name, so a table whose name moved is already covered. This is the
   * case it cannot see: `junctionCarries` returns nothing when the table name
   * is unchanged, so before this an `onDelete` edit on a many-to-many emitted
   * no DDL at all — the registry recorded `restrict` while the database went
   * on cascading.
   *
   * The table is deliberately NOT rebuilt for this. Dropping and recreating a
   * junction to change an action would destroy every link row it holds, for a
   * change that never needed to touch one.
   *
   * @throws NextlyError (validation, `FOREIGN_KEY_ACTION_UNSUPPORTED`) on
   *   SQLite, which cannot alter a constraint.
   */
  private junctionActionChanges(
    tableName: string,
    oldFields: FieldDefinition[],
    newFields: FieldDefinition[],
    targetTables?: CollectionTables
  ): string[] {
    const out: string[] = [];
    // Narrowed once, into a local, as the plain path does: the refusal below
    // removes SQLite and the renderer takes only the dialects that remain.
    const dialect = this.dialect;
    for (const { field: next, from, to } of this.junctionPairs(
      tableName,
      oldFields,
      newFields,
      targetTables
    )) {
      if (from.onDelete === to.onDelete && from.onUpdate === to.onUpdate) {
        continue;
      }

      // Before any dialect question and before the table move is considered:
      // an action the junction's own columns cannot perform is refused on
      // every dialect, rather than emitted for a server to reject halfway.
      this.refuseJunctionSetNull(next, to);

      if (dialect === "sqlite") {
        throw NextlyError.validation({
          errors: [
            {
              path: `fields.${next.name}`,
              code: "FOREIGN_KEY_ACTION_UNSUPPORTED",
              message:
                `"${next.name}" cannot change what happens to its links when ` +
                `a row on either side is deleted or its id changes: SQLite ` +
                `can only alter a link like this by rebuilding ` +
                `"${to.table}", which would destroy the links it holds. ` +
                `Make the change on PostgreSQL or MySQL.`,
            },
          ],
          logContext: {
            tableName,
            field: next.name,
            junctionTable: to.table,
            from: { onDelete: from.onDelete, onUpdate: from.onUpdate },
            to: { onDelete: to.onDelete, onUpdate: to.onUpdate },
          },
        });
      }

      // A junction whose TABLE also moved is rebuilt by the carry path, which
      // already redeclares both keys with the new actions rather than renaming
      // them. Emitting here as well would drop a constraint that move has
      // already replaced. The refusals above still had to run for it, which is
      // why this sits below them rather than at the top of the loop.
      if (from.table !== to.table) continue;

      // Both ends. A junction's row is only meaningful while both the source
      // and the target it names exist, so an edit to what happens on delete
      // applies to each of them.
      //
      // Statement by statement, for the reason the plain path splits them: the
      // runner hands each `--> statement-breakpoint` chunk to a driver whole,
      // and the MySQL adapter refuses a chunk carrying two statements.
      //
      // The derived names are authoritative HERE, unlike on the plain path:
      // this service creates the junction and its keys together, so there is
      // no path that could have installed one under a different name.
      for (const [constraint, column, references] of [
        [to.fkSource, to.sourceColumn, to.sourceTable],
        [to.fkTarget, to.targetColumn, to.targetTable],
      ] as const) {
        out.push(
          ...changeForeignKeyActionStatements(
            {
              type: "change_foreign_key_action",
              tableName: to.table,
              constraintName: constraint,
              columnName: column,
              referencesTable: references,
              referencesColumn: "id",
              fromOnDelete: from.onDelete,
              fromOnUpdate: from.onUpdate,
              toOnDelete: to.onDelete,
              toOnUpdate: to.onUpdate,
            },
            dialect
          ).map(statement => `${statement};`)
        );
      }
    }
    return out;
  }

  /**
   * The junctions this save would carry to a new name, source and destination.
   *
   * Published for the save boundary, which can do what this generator cannot:
   * ask the database whether a destination name is already taken. The tables
   * a collection's own fields name are visible here and refused here; one left
   * behind by an older migration is not, and a rename onto it fails at apply
   * time — in production, where a migration can no longer be refused.
   */
  junctionMoves(
    tableName: string,
    oldFields: FieldDefinition[],
    newFields: FieldDefinition[]
  ): Array<{ from: JunctionShape; to: JunctionShape }> {
    return this.junctionCarries(tableName, oldFields, newFields).filter(
      move => move.from.table !== move.to.table
    );
  }

  /**
   * Refuse a junction move whose destination name the database already holds, before anything is
   * generated: a collection's save and a Single's both ask it, since only the save can ask the
   * database (`junctionMoves`).
   *
   * @throws NextlyError (validation, `JUNCTION_TABLE_IN_USE`) naming the table
   */
  async refuseJunctionMovesOntoLiveTables(
    tableName: string,
    oldFields: FieldDefinition[],
    newFields: FieldDefinition[],
    tableExists: (table: string) => Promise<boolean>
  ): Promise<void> {
    for (const move of this.junctionMoves(tableName, oldFields, newFields)) {
      if (!(await tableExists(move.to.table))) continue;
      throw NextlyError.validation({
        errors: [
          {
            path: "fields",
            code: "JUNCTION_TABLE_IN_USE",
            message:
              `Junction table "${move.from.table}" cannot move to ` +
              `"${move.to.table}": a table of that name already exists in the ` +
              `database. Choose another name, or drop that table first.`,
          },
        ],
        logContext: { from: move.from.table, to: move.to.table },
      });
    }
  }

  /** Every junction table a field list names, by name. */
  private junctionTables(
    tableName: string,
    fields: FieldDefinition[],
    targetTables?: CollectionTables
  ): Map<string, JunctionTable> {
    const tables = new Map<string, JunctionTable>();
    for (const field of fields.filter(usesJunctionTable)) {
      const shape = this.junctionShape(tableName, field, targetTables);
      const known = tables.get(shape.table);
      if (known) known.fields.push(field);
      else tables.set(shape.table, { shape, fields: [field] });
    }
    return tables;
  }

  /**
   * The junctions a save carries from one shape to another rather than
   * dropping and creating: the field renamed ({@link detectJunctionRename}),
   * and every field kept by name, relation unchanged, whose table is named
   * differently now — its `junctionTable` set, edited or cleared. A kept
   * field whose table kept its name has nothing to carry.
   */
  private junctionCarries(
    tableName: string,
    oldFields: FieldDefinition[],
    newFields: FieldDefinition[],
    targetTables?: CollectionTables
  ): Array<{ from: JunctionShape; to: JunctionShape }> {
    // A carry is a pair whose TABLE moves, plus any detected rename — a rename
    // is carried whether or not its table name happened to move, because an
    // explicit `junctionTable` can hold the name still while the field changes.
    return this.junctionPairs(tableName, oldFields, newFields, targetTables)
      .filter(pair => pair.renamed || pair.from.table !== pair.to.table)
      .map(({ from, to }) => ({ from, to }));
  }

  /**
   * Every many-to-many this save KEEPS, paired old shape to new — whether or
   * not its table moved.
   *
   * One pairing, because there were two. {@link junctionCarries} paired for the
   * table move and the action diff paired again for itself, by name only; a
   * save that moved a junction AND edited its actions therefore fell between
   * them, and on SQLite — which can neither alter a constraint nor refuse what
   * it has not been shown — the table was renamed while the old actions stayed
   * enforced and the registry recorded the new ones.
   */
  private junctionPairs(
    tableName: string,
    oldFields: FieldDefinition[],
    newFields: FieldDefinition[],
    targetTables?: CollectionTables
  ): Array<{
    field: FieldDefinition;
    from: JunctionShape;
    to: JunctionShape;
    renamed: boolean;
  }> {
    const newByName = new Map(newFields.map(f => [f.name, f]));
    const pairs = oldFields.filter(usesJunctionTable).flatMap(field => {
      const next = newByName.get(field.name);
      if (!next || !this.sameRelationTarget(field, next)) return [];
      return [
        {
          field: next,
          from: this.junctionShape(tableName, field, targetTables),
          to: this.junctionShape(tableName, next, targetTables),
          renamed: false,
        },
      ];
    });
    const renamed = this.detectJunctionRename(oldFields, newFields);
    if (renamed) {
      pairs.push({
        field: renamed.to,
        from: this.junctionShape(tableName, renamed.from, targetTables),
        to: this.junctionShape(tableName, renamed.to, targetTables),
        renamed: true,
      });
    }
    return pairs;
  }

  /**
   * Refuse a referential action no junction column can perform.
   *
   * Both link columns are created `NOT NULL` — a link row that names nothing
   * on one side is not a link — so `SET NULL` can never hold on either key,
   * on any dialect and at any point in the table's life. MySQL refuses the
   * constraint outright, and because its DDL auto-commits, a rebuild that met
   * the refusal on the second key would already have dropped the first;
   * PostgreSQL accepts the pair and fails later, when the action fires.
   */
  private refuseJunctionSetNull(
    field: FieldDefinition,
    shape: JunctionShape
  ): void {
    if (shape.onDelete !== "SET NULL" && shape.onUpdate !== "SET NULL") return;
    throw NextlyError.validation({
      errors: [
        {
          path: `fields.${field.name}`,
          code: "JUNCTION_CANNOT_SET_NULL",
          message:
            `"${field.name}" links two collections through "${shape.table}", ` +
            `and a link must name a row on both sides — so it cannot be ` +
            `emptied when one of them is deleted or changes its id. Choose ` +
            `"cascade" to remove the link, or "restrict" to prevent the ` +
            `change.`,
        },
      ],
      logContext: {
        junctionTable: shape.table,
        field: field.name,
        onDelete: shape.onDelete,
        onUpdate: shape.onUpdate,
      },
    });
  }

  /**
   * A junction cannot move off a table another field still stores its links
   * in, nor onto a table that already exists. A link row does not say which
   * field made it: moving a shared table would take the other field's links
   * with it and leave that field reading from a table that is gone, and
   * moving onto a live one would pour two fields' links together, or fail on
   * the name. Refused by name, before any statement is written.
   *
   * @throws NextlyError (validation, `JUNCTION_TABLE_IN_USE`)
   */
  private refuseJunctionMoves(
    carries: Array<{ from: JunctionShape; to: JunctionShape }>,
    before: Map<string, JunctionTable>,
    after: Map<string, JunctionTable>
  ): void {
    // One table cannot become two. A definition saved before shared junctions
    // were refused can name the same table from two fields, and giving each of
    // them a table of its own asks this save to rename one table twice: the
    // first statement succeeds, the second meets a table that is no longer
    // there, and the migration stops half-applied with the registry already
    // recording both new names.
    const sources = new Map<string, JunctionShape>();
    for (const { from, to } of carries) {
      if (from.table === to.table) continue;
      const twin = sources.get(from.table);
      if (twin) {
        throw NextlyError.validation({
          errors: [
            {
              path: "fields",
              code: "JUNCTION_TABLE_IN_USE",
              message:
                `Junction table "${from.table}" cannot move to both ` +
                `"${twin.table}" and "${to.table}" in one save: there is one ` +
                `table, and a link does not record which field made it. Give ` +
                `one field its own junction table per save, or remove one of ` +
                `the fields first.`,
            },
          ],
          logContext: { from: from.table, to: [twin.table, to.table] },
        });
      }
      sources.set(from.table, to);
    }
    for (const { from, to } of carries) {
      if (from.table === to.table) continue;
      const stays = after.get(from.table)?.fields[0];
      const occupant = before.get(to.table)?.fields[0];
      if (!stays && !occupant) continue;
      throw NextlyError.validation({
        errors: [
          {
            path: "fields",
            code: "JUNCTION_TABLE_IN_USE",
            message: stays
              ? `Junction table "${from.table}" cannot move to "${to.table}": ` +
                `field "${stays.name}" still stores its links there, and a link ` +
                `does not record which field made it. Remove one of the two ` +
                `fields first, or leave this field's junction where it is.`
              : `Junction table "${from.table}" cannot move to "${to.table}": ` +
                `a table of that name already holds the links of field ` +
                `"${occupant?.name}". Move it in a later save, once that table ` +
                `is gone.`,
          },
        ],
        logContext: { from: from.table, to: to.table },
      });
    }
  }

  /**
   * A junction another entity's field keeps its links in cannot move: there is one table, and the
   * other field would be left naming one that is gone.
   *
   * @throws NextlyError (validation, `JUNCTION_TABLE_IN_USE`)
   */
  private refuseMovingUsedElsewhere(
    carries: Array<{ from: JunctionShape; to: JunctionShape }>,
    usedElsewhere: ReadonlySet<string>,
    described: ReadonlyMap<string, string> = new Map()
  ): void {
    const moved = carries.find(
      ({ from, to }) => from.table !== to.table && usedElsewhere.has(from.table)
    );
    if (moved === undefined) return;
    const { from, to } = moved;
    throw NextlyError.validation({
      errors: [
        {
          path: "fields",
          code: "JUNCTION_TABLE_IN_USE",
          message:
            `Junction table "${from.table}" cannot move to "${to.table}": ` +
            `${described.get(from.table) ?? "something else"} keeps links there too, and one ` +
            `table can't follow both. Remove this field, ` +
            `then add it again under the new name or with the new table. The links stay with the ` +
            `other field.`,
        },
      ],
      logContext: { from: from.table, to: to.table },
    });
  }

  /**
   * The junctions a save leaves behind: a table no field names any more, or a
   * name now used for another relation. Left standing, such a table keeps
   * every link, unread, and a field added later under the same name meets
   * `CREATE TABLE IF NOT EXISTS` and inherits links it never made — or, for
   * another relation, columns it does not have. A table carried to a new
   * name is not left behind.
   */
  private junctionDrops(
    before: Map<string, JunctionTable>,
    after: Map<string, JunctionTable>,
    carriedFrom: Set<string>
  ): string[] {
    return [...before.values()]
      .filter(({ shape }) => !carriedFrom.has(shape.table))
      .filter(({ shape }) => {
        const next = after.get(shape.table);
        return !next || !sameJunctionColumns(shape, next.shape);
      })
      .map(
        ({ shape }) =>
          `DROP TABLE IF EXISTS ${this.quoteIdentifier(shape.table)};`
      );
  }

  /**
   * The junctions a save needs: a table newly named, or a name now used for
   * another relation. A table a junction is carried to already has its links.
   */
  private junctionCreates(
    tableName: string,
    before: Map<string, JunctionTable>,
    after: Map<string, JunctionTable>,
    carriedTo: Set<string>,
    targetTables?: CollectionTables
  ): string[] {
    return [...after.values()]
      .filter(({ shape }) => !carriedTo.has(shape.table))
      .filter(({ shape }) => {
        const previous = before.get(shape.table);
        return !previous || !sameJunctionColumns(previous.shape, shape);
      })
      .map(({ fields }) =>
        this.generateJunctionTable(tableName, fields[0], targetTables)
      );
  }

  /**
   * The junction table a many-to-many field's links live in: the author's own
   * name when the field sets one, else the generated one. Asked here by the
   * CREATE, the DROP and the RENAME alike, so the three cannot name different
   * tables for one field. The rule itself is in `field-column-descriptor`, which the
   * check before a delete asks too.
   */
  junctionTableNameFor(
    sourceTableName: string,
    field: FieldDefinition
  ): string {
    // Generated names through `generateJunctionTableName`, as this method
    // always derived them.
    return junctionTableNameFor(
      sourceTableName,
      field,
      (source, target, name) =>
        this.generateJunctionTableName(source, target, name)
    );
  }

  /**
   * The generated name of the junction table between two tables for one
   * field, by the rule `junctionTableNameFor` applies (`field-column-descriptor`).
   */
  generateJunctionTableName(
    sourceTable: string,
    targetTable: string,
    fieldName: string
  ): string {
    return junctionTableNameBetween(sourceTable, targetTable, fieldName);
  }

  // ==================== TYPE MAPPING METHODS ====================

  /**
   * Map field type to SQL column type (dialect-aware)
   *
   * This is a SECOND field-to-column mapping. The canonical one is
   * `getColumnDescriptor` in `domains/schema/services/field-column-descriptor`,
   * which the runtime Drizzle table and the schema diff both read, and the two
   * do not agree: a plain `text` field renders here as `text` on MySQL and as
   * `varchar(255)` there. A table created from this map is therefore compared
   * against a schema that describes it differently.
   *
   * Only the `slug` column is routed to the canonical descriptor so far — see
   * `canonicalSlugType` — because that is the one this class indexes on
   * creation, where the disagreement stops being cosmetic and refuses the DDL
   * outright. Converging the rest belongs with the column-descriptor
   * consolidation rather than with a per-column patch.
   */
  /**
   * The column a number field reaches, for the dialect this service builds for.
   *
   * Two independent things can ask for fractions and they mean different storage. `dbType:
   * "decimal"` asks for exact fixed point, which is what money needs and what nothing else should
   * use; `options.format === "float"` is the UI's way of asking for an ordinary fractional number.
   * Silence means whole numbers.
   *
   * 🔴 "Exact" holds on PostgreSQL and MySQL, which have a real fixed-point type. SQLite has only
   * NUMERIC affinity: it stores what it can as an exact value and falls back to binary floating
   * point, and this package reads number columns back as JavaScript numbers either way. The column
   * is therefore the best storage SQLite offers rather than a guarantee, which is the same caveat
   * `NumberFieldConfig` already carries.
   *
   * Read here rather than inline in each dialect map because the same three-way answer is needed
   * three times, and a map that answered it per dialect is how one of the three came to be missing
   * from all of them.
   */
  private numberColumnType(
    options: FieldDefinition["options"],
    storage: Pick<FieldDefinition, "dbType" | "precision" | "scale"> | undefined
  ): string {
    if (storage?.dbType === "decimal") {
      // 🔴 Asked, not restated. The descriptor owns the decimal defaults and the per-dialect
      // spelling, and both are read by the runtime table and the schema diff. Copying them here
      // would be a second source of truth for the very question whose two answers produced this
      // defect: a later change to a default or a dialect rendering would make a newly created
      // table disagree with the schema that binds it, silently and only on one path.
      //
      // The dimensions are validated before this point, so what reaches the descriptor is a shape
      // it can render rather than whatever a request happened to carry.
      const described = getColumnDescriptor(
        {
          name: "n",
          type: "number",
          dbType: "decimal",
          precision: storage.precision,
          scale: storage.scale,
        },
        this.dialect,
        "collection"
      );
      if (described) return described.dialectType;
    }
    if (options?.format === "float") {
      return this.dialect === "sqlite" ? "real" : "decimal(10,2)";
    }
    return "integer";
  }

  /** The fields whose columns sit on a table's row, as the table stores them. */
  private rowColumnFields(
    tableName: string,
    fields: FieldDefinition[],
    options?: { isSingle?: boolean; hasStatus?: boolean }
  ): FieldDefinition[] {
    // Those inside a group with no name are stored where it sits, as the runtime table and the
    // desired schema read them (`fieldsStoredOnRow`): handed the group itself, column naming read
    // its missing name and stopped. A Single's, those included, in its table's shape, and a
    // collection's keeping drafts in its (`draftRowFields`).
    const stored = fieldsStoredOnRow(fields);
    return (
      this.singleRowFields(tableName, stored, options?.isSingle) ??
      (options?.isSingle === true
        ? null
        : this.draftRowFields(
            tableName,
            stored,
            options?.hasStatus === true
          )) ??
      stored
    );
  }

  /**
   * A collection's fields as its table stores them while it keeps drafts (`asDraftRowColumnField`):
   * a required field's column accepts NULL, since a draft may leave it empty and publishing holds
   * the entry to `required`. A required relationship keeps the delete action its `required`
   * resolves to (`relationOnDelete`: restrict), stated on the copy, so only the column's nullability moves.
   * Null when the table is a Single's, the collection keeps no drafts, or no field changes, so the
   * caller goes on with the list it has.
   */
  private draftRowFields(
    tableName: string,
    fields: FieldDefinition[],
    keepsDrafts: boolean
  ): FieldDefinition[] | null {
    if (!keepsDrafts || tableName.startsWith("single_")) return null;
    const shaped = fields.map(field => {
      const relaxed = asDraftRowColumnField(field, true);
      if (relaxed === field || field.options?.onDelete !== undefined) {
        return relaxed;
      }
      return field.type === "relationship"
        ? {
            ...relaxed,
            // What `relationOnDelete` resolves a required relationship with no
            // declared action to.
            options: { ...field.options, onDelete: "restrict" as const },
          }
        : relaxed;
    });
    return shaped.some((field, i) => field !== fields[i]) ? shaped : null;
  }

  /**
   * A Single's fields as its table stores them (`asSingleRowColumnField`): a required relationship
   * or upload naming one entry gets a column that accepts NULL, because the Single's one entry is
   * created on its first read with nothing chosen. Null when the table is not a Single's, or no
   * field changes, so the caller goes on with the list it has.
   */
  private singleRowFields(
    tableName: string,
    fields: FieldDefinition[],
    isSingle?: boolean
  ): FieldDefinition[] | null {
    if (isSingle !== true && !tableName.startsWith("single_")) return null;
    const shaped = fields.map(field =>
      asSingleRowColumnField(field, "collection")
    );
    return shaped.some((field, i) => field !== fields[i]) ? shaped : null;
  }

  /**
   * Refuse decimal dimensions that cannot safely become part of a type.
   *
   * `precision` and `scale` are interpolated into DDL, and on this path they arrive from a request
   * payload that is only name- and plugin-validated. A value that is not an integer therefore
   * reaches the template verbatim, which at best renders a migration no engine accepts and at worst
   * carries whatever the string contains into a statement.
   *
   * The same rule the code-first config already enforces, reused rather than restated: the ranges
   * and the scale-not-greater-than-precision check are one definition, so the Schema Builder cannot
   * accept a shape `defineCollection` rejects.
   */
  private assertDecimalDimensions(fields: FieldDefinition[]): void {
    const errors: BaseValidationError[] = [];
    fields.forEach((field, index) => {
      validateNumberDecimalDimensionsShared(field, `fields[${index}]`, errors);
    });
    if (errors.length > 0) {
      throw NextlyError.validation({
        errors: errors.map(e => ({
          path: e.path,
          code: e.code,
          message: e.message,
        })),
      });
    }
  }

  mapFieldTypeToSQL(
    declaredType: string,
    length?: number,
    options?: FieldDefinition["options"],
    validation?: FieldDefinition["validation"],
    /**
     * What a number field says about how it wants to be stored.
     *
     * Passed as its own argument because this map is reached from six call
     * sites and four of them used to hand over only a type and a length, which
     * is why an exact-decimal field silently became a whole-number column: the
     * facts that decide it never arrived. Optional so a caller that genuinely
     * has no field (a storage token resolved from a plugin type) is unchanged.
     */
    numberStorage?: Pick<FieldDefinition, "dbType" | "precision" | "scale">
  ): string {
    // A contributed type persists as its storage primitive, and this map has
    // never heard of the token it is declared under. Left unresolved it falls
    // through to `text`, so the column the DDL creates and the column the ORM
    // binds describe different things. The same resolution `getColumnDescriptor`
    // and the missing-column scan already make.
    const type = storageTypeToken({ type: declaredType }) ?? declaredType;

    // 🔴 Only a field DECLARED as the built-in number states how a number is stored.
    //
    // A plugin type resolves to the `number` storage primitive above, but `dbType`, `precision` and
    // `scale` are the built-in number field's own vocabulary — a plugin's payload carrying them
    // means something to the plugin, not to this map. Honouring them would give the plugin a decimal
    // column while `getColumnDescriptor` still describes its storage primitive as an integer, so the
    // ORM would bind a different shape than the table has and every diff would propose the change
    // again. It also routes around the dimension validation, which only inspects fields whose type
    // IS `number` and would never see the values being interpolated here.
    const storage = declaredType === "number" ? numberStorage : undefined;

    if (this.dialect === "sqlite") {
      // SQLite type mapping. SQLite has dynamic typing, so types are simplified.
      const sqliteTypeMap: Record<string, string> = {
        text: "text",
        textarea: "text",
        number: this.numberColumnType(options, storage),
        checkbox: "integer", // SQLite uses 0/1 for boolean
        date: "integer", // Store as Unix timestamp
        email: "text",
        password: "text",
        code: "text",
        richText: "text",
        json: "text", // JSON stored as text in SQLite
        chips: "text", // Chips stored as JSON text in SQLite
        relationship: "text", // Store foreign key as text (UUID or ID)
      };
      return sqliteTypeMap[type] || "text";
    }

    // MySQL type mapping
    if (this.dialect === "mysql") {
      const mysqlTypeMap: Record<string, string> = {
        text:
          options?.variant === "short"
            ? `varchar(${validation?.maxLength || 255})`
            : "text",
        textarea: "text",
        number: this.numberColumnType(options, storage),
        checkbox: "boolean",
        date: "timestamp",
        email: `varchar(${validation?.maxLength || 255})`,
        password: `varchar(${validation?.maxLength || 255})`,
        code: "text",
        richText: "text",
        json: "json", // MySQL uses 'json' type, not 'jsonb'
        chips: "json", // Chips stored as JSON array
        relationship: "varchar(36)", // Store foreign key as varchar(36) for UUIDs
      };
      return mysqlTypeMap[type] || "text";
    }

    // PostgreSQL type mapping (default)
    const typeMap: Record<string, string> = {
      text:
        options?.variant === "short"
          ? `varchar(${validation?.maxLength || 255})`
          : "text",
      textarea: "text",
      number: this.numberColumnType(options, storage),
      checkbox: "boolean",
      date: "timestamp",
      email: `varchar(${validation?.maxLength || 255})`,
      password: `varchar(${validation?.maxLength || 255})`,
      code: "text",
      richText: "text",
      json: "jsonb",
      chips: "jsonb", // Chips stored as JSON array
      relationship: "text", // Store foreign key as text (UUID or ID)
    };
    return typeMap[type] || "text";
  }

  /**
   * Get a sensible default value for a field type.
   * Used when adding NOT NULL columns to existing tables.
   */
  private getDefaultValueForType(
    type: string,
    field?: Partial<FieldDefinition>
  ): string {
    return backfillDefaultForType({
      type,
      field,
      dialect: this.dialect,
      formatDefaultValue: (value, storageToken) =>
        this.formatDefaultValue(value, storageToken),
      jsonArrayTypes: this.backfillJsonArrayTypes(type, field),
    });
  }

  /**
   * The types this path backfills with an empty JSON list: `chips`, and a relationship holding a
   * list of ids, whose empty is an empty list rather than no reference. Only such a list, and only
   * one with no minimum: a relation to several collections holds one `{ relationTo, value }`
   * reference, and a list that must hold entries holds none in `[]`, so each keeps the refusal a
   * required relation without a backfill gets.
   *
   * The one answer behind both renderings of an added column's fill: the SQL literal
   * (`getDefaultValueForType`) the preflight accepts, and the value the apply binds
   * (`addedColumnFillValue`). Decided apart, the preflight would accept a column the apply then
   * cannot fill.
   */
  private backfillJsonArrayTypes(
    type: string,
    field?: Partial<FieldDefinition>
  ): ReadonlySet<string> {
    const storesList =
      field !== undefined &&
      relationStorageShape(field) === "list" &&
      !((field.minRows ?? 0) > 0);
    return storesList
      ? new Set([...COLLECTION_JSON_ARRAY_TYPES, type])
      : COLLECTION_JSON_ARRAY_TYPES;
  }

  /**
   * Format a default value for SQL (dialect-aware)
   */
  formatDefaultValue(value: unknown, declaredType: string): string {
    // Resolved for the same reason the type map is: a contributed token names
    // none of the branches below, so a structured default would fall through
    // to the string arm and be written as `[object Object]`.
    const type = storageTypeToken({ type: declaredType }) ?? declaredType;

    // Handle string-like types (need quotes in SQL)
    if (
      type === "text" ||
      type === "textarea" ||
      type === "email" ||
      // An icon id ("lucide:star") is a string; its config gate admits only
      // lowercase letters, digits, hyphens and one colon, so it quotes safely.
      type === "icon" ||
      type === "password" ||
      type === "richText" ||
      type === "code" ||
      type === "select" ||
      type === "radio"
    ) {
      return quotedSqlString(value);
    }

    // Handle checkbox (SQLite uses 0/1, PostgreSQL uses TRUE/FALSE)
    if (type === "checkbox") {
      if (this.dialect === "sqlite") {
        return value ? "1" : "0";
      }
      return value ? "TRUE" : "FALSE";
    }

    // Handle JSON (needs to be a quoted JSON string)
    if (type === "json") {
      return quoteExpressionSqlDefault(
        typeof value === "string" ? value : JSON.stringify(value),
        this.dialect
      );
    }

    // Handle date/timestamp
    if (type === "date") {
      // SQLite stores timestamps as integers (Unix timestamp)
      if (this.dialect === "sqlite" && typeof value === "string") {
        // If it's a date string, convert to timestamp
        const timestamp = new Date(value).getTime() / 1000;
        return String(Math.floor(timestamp));
      }
      return quotedSqlString(value);
    }

    // Handle numeric types (no quotes)
    if (type === "number") {
      return String(value);
    }

    // Handle relationship (text field, needs quotes)
    if (type === "relationship") {
      return `'${String(value)}'`;
    }

    // Default: return as-is for numbers, quote for everything else
    return String(value);
  }

  // ==================== UTILITY METHODS ====================

  /**
   * Convert snake_case to camelCase
   */
  toCamelCase(str: string): string {
    return str.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
  }

  /**
   * Map onDelete action to SQL syntax
   */
  mapOnDeleteAction(action: string): string {
    const actionMap: Record<string, string> = {
      cascade: "CASCADE",
      "set null": "SET NULL",
      restrict: "RESTRICT",
      "no action": "NO ACTION",
    };
    return actionMap[action.toLowerCase()] || "SET NULL";
  }

  /**
   * Map onUpdate action to SQL syntax
   */
  mapOnUpdateAction(action: string): string {
    const actionMap: Record<string, string> = {
      cascade: "CASCADE",
      "set null": "SET NULL",
      restrict: "RESTRICT",
      "no action": "NO ACTION",
    };
    return actionMap[action.toLowerCase()] || "NO ACTION";
  }
}

/**
 * A value as an SQL string literal: in single quotes, each quote inside doubled, which every
 * supported dialect reads back as one quote. A value holding an apostrophe ("Editor's pick")
 * otherwise ends the literal early and the statement is refused.
 */
function quotedSqlString(value: unknown): string {
  return `'${String(value).replace(/'/g, "''")}'`;
}
