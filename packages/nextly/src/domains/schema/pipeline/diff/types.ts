// Operation types - the structured representation of schema changes.
//
// Replaces the F4 PR 1 approach of parsing raw SQL strings emitted by
// drizzle-kit's pushSchema. Operations are emitted by our diff() function
// (see ./diff.ts) and consumed by:
//   - RegexRenameDetector (groups DROP+ADD pairs into rename candidates)
//   - PromptDispatcher (renders prompts for renames + destructive ops)
//   - PreResolutionExecutor (runs SQL for ops we own: rename, drop)
//   - The remaining pushSchema call for purely additive ops
//
// Why operations instead of SQL strings:
// drizzle-kit's pushSchema invokes a TTY-prompting columnsResolver when it
// sees a DROP+ADD pair on the same table. There is no public API to bypass
// this. By computing our own diff and pre-executing renames ourselves, we
// ensure pushSchema never sees a rename ambiguity, so its prompt never
// for the full Option E rationale.

import type { LocalizedColumnKind } from "../../../i18n/migration/types";

// Lightweight column representation - just what we need for diff + SQL gen.
// Not a full Drizzle column descriptor; we don't track every Drizzle attribute.
export interface ColumnSpec {
  name: string;
  // Raw type token as it appears in DDL or as introspected from
  // information_schema.columns.udt_name (PG) / COLUMN_TYPE (MySQL) /
  // PRAGMA table_info.type (SQLite). Examples: "text", "varchar(255)",
  // "int4", "uuid", "timestamptz", "bpchar".
  type: string;
  nullable: boolean;
  // Raw default expression as written in DDL. Undefined when no default.
  // Examples: "'foo'::text", "now()", "0", "true", "gen_random_uuid()".
  default?: string;
  // `true` when the column is the table's primary key. Recorded from the
  // desired side, which reads it from the Drizzle column; introspected
  // snapshots leave it undefined, and so do snapshots written before this
  // field existed. Both read as "not known to be a primary key", which only
  // costs the nullability exemption the diff grants primary keys — never a
  // wrong op.
  primaryKey?: boolean;
  // `true` when the DATABASE assigns this column's value — `col.serial()`.
  //
  // Carried separately from `type` because the two answer different
  // questions. `type` is what introspection REPORTS (`int4` on PostgreSQL,
  // `int` on MySQL) so the desired and live sides compare equal; this is what
  // the DDL has to SAY so the sequence or AUTO_INCREMENT exists at all.
  // Without it the generated migration produced a plain integer key, and every
  // insert that omitted the column failed after the module applied — while dev
  // push, which builds from Drizzle's own serial builders, worked.
  //
  // Recorded only on the desired side. Introspection reports the mechanism
  // through `ownedSequenceDefault` (PostgreSQL) or the column's EXTRA
  // (MySQL), and the diff must not read this field for the same reason it
  // must not read `typeModifier`.
  autoIncrement?: boolean;
  // `true` when the column holds a JSON list of references that a scalar
  // column may have held before: a component's many-to-many, `hasMany` or
  // polymorphic relation. Recorded only on the desired side, and read only to
  // mark a type change INTO this column as a reference-list conversion (see
  // ChangeColumnTypeOp.conversion), because a plain cast cannot read a bare id
  // or a PostgreSQL array literal as a list.
  holdsReferenceList?: boolean;
  // `true` when the column holds ONE reference: a relationship to one row of one collection,
  // backed by a foreign key. Recorded only on the desired side, and read only to mark a type change
  // into this column FROM a JSON list (the field switched from many related entries to one) as a
  // `referenceScalar` conversion, since no cast reads a list's one id out of it.
  holdsSingleReference?: boolean;
  // How a relation's column stores its value (`relationStorageShape`): one id, a list of ids, or
  // `{ relationTo, value }` references to several collections, one or a list. Recorded on the
  // desired side for every relation column, so a migration snapshot carries it; on the live side
  // only where a road knows what the field was (the registry's recorded fields), since the column's
  // type does not always tell (SQLite keeps all four as text). When both sides state it and they
  // differ, the diff plans the change from it (`ChangeColumnTypeOp.conversion`). Absent on either
  // side, as in a snapshot written before it was recorded, the diff reads the type alone.
  referenceShape?: "one" | "list" | "targets" | "targetList";
  // `true` when the live default is a `nextval()` over the sequence this
  // column OWNS — what PostgreSQL materialises for a `serial` declaration.
  // Recorded only when true, and only by PostgreSQL introspection: no other
  // dialect has sequences in a default, and the desired side never spells the
  // default at all.
  //
  // Ownership is the point. A column can hold a `nextval()` default over a
  // sequence it does not own, either because someone pointed it at one
  // deliberately or because a `serial` column was later repointed. Those are
  // real defaults and the diff must keep reporting them; only the implicit
  // one may be suppressed. Reading the shape of the expression cannot tell
  // the two apart, which is why this is carried in the snapshot rather than
  // re-derived in the diff.
  ownedSequenceDefault?: boolean;
  // The size or precision the column was DECLARED with, when it has one:
  // "255" for varchar(255), "10,2" for numeric(10,2). Absent when the type
  // carries no modifier.
  //
  // Separate from `type` deliberately, and the diff must never read it.
  // `normalizeType` strips modifiers precisely so the live side (which on
  // PostgreSQL reads `udt_name` and cannot report one) and the desired side
  // (which authors lengths) compare equal — folding the modifier into `type`
  // would emit a `change_column_type` for every core column of every existing
  // PostgreSQL database, which is the whole failure that strip prevents.
  //
  // Recorded so a consumer that legitimately needs the width can ask for it
  // without re-deriving it from a string the strip has already flattened.
  typeModifier?: string;
  // The collation a MySQL text column compares by, where it matters: the
  // desired side states it only for a column that must compare exactly (a
  // collection's `slug`, the server's exact NO PAD collation such as
  // `utf8mb4_0900_bin`), and MySQL introspection reports the
  // live one for every text column. `""` stands for "the table's default",
  // for a snapshot written before collations were recorded. The diff plans a
  // change only where both sides state one and they differ, so a column the
  // desired side says nothing about is never moved, and a live side compared
  // with a snapshot that recorded none reports no drift.
  collation?: string;
}

export interface IndexSpec {
  name: string;
  /** Empty when `expression` is set. Order is significant. */
  columns: string[];
  unique: boolean;
  /**
   * A partial-index predicate, stored per dialect in canonical form.
   *
   * PostgreSQL and SQLite only. MySQL has no partial indexes, so an index
   * carrying this is REFUSED there rather than created without the predicate —
   * a "unique" index over more rows than intended enforces a constraint
   * nobody asked for, and silently.
   */
  where?: string;
  /**
   * An expression index, as per-dialect SQL.
   *
   * Carried separately from `columns` because the converter reports an
   * expression index with an EMPTY column list: a comparison that counted
   * indexes would find the right number and the wrong ones.
   */
  expression?: string;
  /**
   * PostgreSQL's access method, where it is not the default B-tree: `hash`,
   * for an equality-only lookup on a column with no length bound. A B-tree
   * entry must fit about a third of a page (2,704 bytes), so a longer value
   * fails the write that stores it; a hash index keeps a fixed-size hash of
   * any value. PostgreSQL builds one on a single column and never as unique.
   * MySQL and SQLite ignore it.
   *
   * Not part of an index's identity (`indexKey`): introspection reads an
   * index's keys, not its method, so keying on it would plan the index again
   * on every push.
   */
  method?: "hash";
}

/**
 * A foreign key the database enforces.
 *
 * Distinct from `ExtensionColumn.references`, which records a target for
 * documentation and validation and creates nothing. This is the constraint
 * itself, and it is only representable now that the diff can see one.
 */
export interface ForeignKeySpec {
  /** `fk_<table>_<cols>`, hashed past 63 exactly as index names are. */
  name: string;
  columns: string[];
  referencesTable: string;
  referencesColumns: string[];
  onDelete: ReferentialAction;
  onUpdate: ReferentialAction;
}

export type ReferentialAction =
  | "cascade"
  | "set null"
  | "restrict"
  | "no action"
  | "set default";

/** A check constraint, as SQL the dialect evaluates. */
export interface CheckSpec {
  name: string;
  /** Per-dialect SQL, because the expression languages differ. */
  sql: string;
}

export interface TableSpec {
  name: string;
  columns: ColumnSpec[];
  /**
   * Foreign keys, when the table's source tracked them.
   *
   * `undefined` means "not tracked", exactly as `indexes` does, so a snapshot
   * written before this field existed skips the dimension rather than being
   * read as "this table has none" — which would propose dropping every
   * constraint on every existing database.
   */
  foreignKeys?: ForeignKeySpec[];
  /** Check constraints, with the same `undefined` meaning as `foreignKeys`. */
  checks?: CheckSpec[];
  // undefined = "no index data tracked" (pre-C1 snapshots) — the diff/drift
  // index dimension is SKIPPED for such tables. [] = tracked, none.
  indexes?: IndexSpec[];
  // `true` when this entity has content-localization enabled, so its
  // translatable columns live in the migration-owned companion `_locales` table
  // rather than here. Recorded ONLY when true — `undefined` means "not localized,
  // OR a pre-marker snapshot that never tracked this". Both read as "don't know
  // that it was localized", which is exactly the safe answer: migrate:create only
  // emits a DISABLE transition when it sees an explicit `true`, so it can never
  // false-positive on the common "add fields to a non-localized collection" case.
  //
  // This is a config-derived marker: DB-introspected snapshots cannot know it and
  // leave it undefined, so it is deliberately NOT part of the diff/drift
  // comparison — it only drives companion migration planning.
  localized?: boolean;
  // the companion's column names at the time this snapshot was written, recorded
  // alongside `localized`. This is the AUTHORITATIVE answer to "what actually lives in the
  // `_locales` table", which a later DISABLE needs in order to bring exactly those columns
  // home. Re-deriving the list from the new config instead would be wrong in both directions:
  // a field whose `localized: true` was removed in the same edit would be missed, and a
  // translatable field ADDED in the same edit would be restored from a companion that never
  // held it (emitting SQL that fails on apply). Present only when `localized` is true.
  localizedColumns?: string[];
  // Which of those columns are unique within each language, and so carry a per-language unique
  // index on the companion. `migrate:create` compares it with the next config to add or drop
  // those indexes, which nothing else in the snapshot records. Present only when some are.
  //
  // Each entry carries what its column stores, because the next migration may be the one that
  // removes or renames it: that file's DOWN recreates the index, and the config it is generated
  // from no longer describes the column to say whether it holds text. An older snapshot names
  // the column alone, and is read as text, which is what every such snapshot assumed.
  uniqueLocalizedColumns?: (
    | string
    | { column: string; kind: LocalizedColumnKind }
  )[];
  // The companion's overlay columns at the time this snapshot was written: one for each repeater
  // or group keeping one structure in every language with text inside, its structure staying on
  // the main table. Kept apart from `localizedColumns` on purpose: an overlay is never moved
  // between the tables (a disable, a field leaving translation), only added empty when its
  // container starts keeping text. Present only when there are some.
  overlayColumns?: string[];
}

/**
 * Names of the elements a contributor added to a table another owner declares.
 *
 * Recorded beside a stored copy of that table, because the copy alone cannot
 * say which of its parts were the contributor's: an element the owner has
 * since removed looks exactly like one the contributor added.
 */
export interface ContributedElements {
  columns: string[];
  indexes: string[];
  foreignKeys: string[];
  checks: string[];
}

// A snapshot of either the live DB state or the desired state. Only includes
// MANAGED tables (filtered by MANAGED_TABLE_PREFIXES_REGEX from F3).
export interface NextlySchemaSnapshot {
  tables: TableSpec[];
}

// =============================================================================
// Operation union
// =============================================================================

export type Operation =
  | AddTableOp
  | DropTableOp
  | RenameTableOp
  | AddColumnOp
  | DropColumnOp
  | RenameColumnOp
  | ChangeColumnTypeOp
  | ChangeColumnNullableOp
  | ChangeColumnDefaultOp
  | ChangeColumnCollationOp
  | AddIndexOp
  | DropIndexOp
  | AddCheckOp
  | DropCheckOp
  | AddForeignKeyOp
  | DropForeignKeyOp
  | ChangeForeignKeyActionOp;

export interface AddTableOp {
  type: "add_table";
  table: TableSpec;
}

export interface DropTableOp {
  type: "drop_table";
  tableName: string;
}

export interface RenameTableOp {
  type: "rename_table";
  fromName: string;
  toName: string;
}

export interface AddColumnOp {
  type: "add_column";
  tableName: string;
  column: ColumnSpec;
}

// drop_column carries the previous column type so the rename detector
// can read fromType without a separate lookup. Otherwise the detector
// would have to re-introspect the live DB at detection time.
export interface DropColumnOp {
  type: "drop_column";
  tableName: string;
  columnName: string;
  columnType: string;
}

export interface RenameColumnOp {
  type: "rename_column";
  tableName: string;
  fromColumn: string;
  toColumn: string;
  fromType: string;
  toType: string;
}

export interface ChangeColumnTypeOp {
  type: "change_column_type";
  tableName: string;
  columnName: string;
  fromType: string;
  toType: string;
  /**
   * How the stored values are carried into the new type, when a plain cast cannot carry them.
   *
   * `referenceList`: the column becomes the JSON list of references a relation keeps on its row,
   * from a scalar column that held a bare id, a PostgreSQL array literal or a JSON list. Rendered by
   * `pipeline/reference-list-conversion.ts`, and run by the pre-resolution executor before either
   * apply route, so neither the fast-path emitter nor drizzle-kit casts the column itself.
   *
   * `referenceScalar`: the list column back to a single reference: the generated DOWN of that
   * conversion, and a relation switched from many related entries to one. A one-item list becomes
   * its id and an empty one no reference; a longer list cannot fit in one id, so it is refused
   * rather than drop references (an apply counts those rows and refuses before anything runs).
   *
   * On SQLite the column is text either way, so the same two conversions are planned with the
   * type unchanged (`referenceShape`) and rewrite the stored values in place.
   *
   * `requireEmpty`: the relation switches to or from naming several collections, whose
   * `{ relationTo, value }` references no conversion makes or reads back. Planned as an op of its
   * own with the type unchanged, ahead of every other, it refuses while a row holds a value: an
   * apply counts first, and a migration file runs it as a guard statement before any DDL. Any type
   * change the switch also needs follows as an ordinary one.
   *
   * Absent for every other type change.
   */
  conversion?: "referenceList" | "referenceScalar" | "requireEmpty";
  /**
   * The nullability and default the column must still have afterwards, when the caller knows them.
   *
   * 🔴 Only MySQL needs these, and it needs them absolutely. Its type change is spelled
   * `MODIFY COLUMN <name> <type>`, which RESTATES the whole definition — so a column that was
   * `NOT NULL DEFAULT 0` becomes nullable with no default unless both travel with the type. There
   * is no separate statement to put them back: `change_column_nullable` cannot be rendered for
   * MySQL at all, by design, because it would need the type it does not carry.
   *
   * PostgreSQL ignores them: it changes a type without disturbing either, and expresses each as its
   * own statement.
   *
   * Optional because a caller inside the apply pipeline does not need them — the schema push that
   * follows reconciles nullability and defaults against the desired snapshot. A generated migration
   * file has no such second pass, which is where omitting them silently changed the column.
   */
  nullable?: boolean;
  columnDefault?: string;
  /**
   * The collation the column must keep, where the desired side states one
   * (MySQL's slug): `MODIFY COLUMN` resets a collation it does not restate.
   */
  collation?: string;
  /** The collation the column had before, which the inverse restates. */
  fromCollation?: string;
  /**
   * The same two facts about the column BEFORE the change.
   *
   * Carried for the same reason `fromType` is: an inverse operation has to restate the definition it
   * is returning the column to, and on MySQL `MODIFY COLUMN` deletes whatever it does not restate.
   * Without these a generated DOWN converts the type back and silently drops the `NOT NULL` and the
   * default the column originally had.
   */
  fromNullable?: boolean;
  fromColumnDefault?: string;
}

export interface ChangeColumnNullableOp {
  type: "change_column_nullable";
  tableName: string;
  columnName: string;
  fromNullable: boolean;
  toNullable: boolean;
}

export interface ChangeColumnDefaultOp {
  type: "change_column_default";
  tableName: string;
  columnName: string;
  fromDefault: string | undefined;
  toDefault: string | undefined;
}

/**
 * A MySQL column moved to another collation, its values unchanged: `MODIFY
 * COLUMN` restates the whole column, so the desired `column` is carried.
 * Moving to an exact NO PAD collation (`utf8mb4_0900_bin`,
 * `utf8mb4_nopad_bin`) can never make two stored values equal, so a unique
 * index over the column always rebuilds. One that pads trailing spaces
 * (`utf8mb4_bin`) can, and the apply refuses it first where it would
 * (`assertCollationsKeepValuesApart`).
 */
export interface ChangeColumnCollationOp {
  type: "change_column_collation";
  tableName: string;
  columnName: string;
  column: ColumnSpec;
  fromCollation: string;
  toCollation: string;
}

export interface AddIndexOp {
  type: "add_index";
  tableName: string;
  index: IndexSpec;
}

export interface DropIndexOp {
  type: "drop_index";
  tableName: string;
  index: IndexSpec;
}

/**
 * A check constraint is added and dropped by NAME. The expression itself is
 * per-dialect SQL and is compared textually: a changed expression becomes a
 * drop plus an add under the same name, because no dialect edits a check's
 * expression in place.
 */
export interface AddCheckOp {
  type: "add_check";
  tableName: string;
  check: CheckSpec;
}

export interface DropCheckOp {
  type: "drop_check";
  tableName: string;
  check: CheckSpec;
}

/**
 * A foreign key is added and dropped whole. Compared STRUCTURALLY (columns,
 * target, actions) rather than textually, because introspection reports those
 * reliably on every dialect; a changed action alone arrives as a
 * `change_foreign_key_action` from the column-level diff when the name and
 * shape are unchanged.
 */
export interface AddForeignKeyOp {
  type: "add_foreign_key";
  tableName: string;
  foreignKey: ForeignKeySpec;
}

export interface DropForeignKeyOp {
  type: "drop_foreign_key";
  tableName: string;
  foreignKey: ForeignKeySpec;
  /**
   * `true` when a column it constrains is converted between one reference and a list in the same
   * plan: the key has to go before the conversion, which no database runs over a key it would
   * break, so it runs in the pre-resolution pass ahead of it (`isPreResolutionOp`).
   */
  beforeConversion?: true;
  /**
   * `true` when a key on the same columns, under another name, replaces this one in the same plan:
   * the replacement is added first and this one dropped after it, so the columns are never left
   * without a key, even where each schema statement commits on its own (MySQL).
   */
  afterReplacement?: true;
}

/**
 * Change what a foreign key does to its rows when the row it points at is
 * deleted or its key updated, leaving the constraint's name, column and target
 * exactly as they are.
 *
 * A referential action is not a property of the column, which is why this is
 * its own operation rather than a field on a column change: the column's type,
 * nullability and default all stay put, and the rewrite paths that serve those
 * would rebuild storage for a change that only touches a constraint.
 *
 * No dialect can edit an action in place, so every implementation drops the
 * constraint and declares it again. The name is unchanged by definition here,
 * and that is what forces two statements rather than one: MySQL rejects a drop
 * and an add of one name in a single `ALTER TABLE` outright (bug #68286, error
 * 1826), and on PostgreSQL a single statement would depend on the order the
 * server runs its subcommands in, which nothing here can test. SQLite cannot
 * alter a constraint at all and refuses, as it already does for an in-place
 * type, nullability or default change.
 */
export interface ChangeForeignKeyActionOp {
  type: "change_foreign_key_action";
  tableName: string;
  /** Unchanged by this operation: it is dropped and redeclared under it. */
  constraintName: string;
  columnName: string;
  referencesTable: string;
  referencesColumn: string;
  // Both sides are recorded, as every other change operation records them, so
  // `migrate:create` can write the inverse by swapping them.
  /** Already mapped to the dialect's spelling, e.g. "CASCADE", "NO ACTION". */
  fromOnDelete: string;
  fromOnUpdate: string;
  toOnDelete: string;
  toOnUpdate: string;
}

// =============================================================================
// Operation classification helpers
// =============================================================================

// Operations we PRE-RESOLVE (run via our own SQL before calling pushSchema):
//   - rename_column / rename_table: avoid drizzle-kit's TTY prompt
//   - drop_index: must run in the same phase as drop_column and BEFORE it —
//     SQLite refuses ALTER TABLE ... DROP COLUMN while an index still covers
//     the column, so leaving index drops to the later additive pass strands
//     every indexed-column drop (upload/relationship auto-indexes, unique,
//     index: true) behind an already-failed statement
//   - drop_column / drop_table: ensure F5's destructive-confirm runs first,
//     and stay symmetric with the pre-rename phase (ops we own end-to-end)
//
// Pre-dropping the index only reaches uniques that exist as a separate object.
// A `unique: true` field created AT THE SAME TIME as its SQLite table is
// rendered as a column-level UNIQUE inside CREATE TABLE, which SQLite backs
// with an internal `sqlite_autoindex_*`. That name is deliberately outside the
// managed set, no drop_index op is ever planned for it, and DROP INDEX cannot
// remove it in any case — so dropping such a column still fails with "cannot
// drop UNIQUE column". Fields that gained their unique later go through
// CREATE UNIQUE INDEX / ADD CONSTRAINT and are covered.
//
// Operations we let pushSchema handle (purely additive; no prompt in API):
//   - add_table, add_column, add_index
//   - change_column_type, change_column_nullable, change_column_default
export const PRE_RESOLUTION_OP_TYPES: ReadonlyArray<Operation["type"]> = [
  "rename_column",
  "rename_table",
  // Run as core's own statement on either route: drizzle-kit reads no
  // collation, so it would neither plan nor keep one.
  "change_column_collation",
  "drop_index",
  "drop_column",
  "drop_table",
] as const;

export function isPreResolutionOp(op: Operation): boolean {
  // A foreign key on a column converted in the same plan is dropped ahead of the conversion.
  if (op.type === "drop_foreign_key" && op.beforeConversion === true) {
    return true;
  }
  // A reference-list conversion runs here too, before the apply chooses a route: drizzle-kit would
  // otherwise cast the column itself, and a plain cast refuses the values it holds.
  return (
    (PRE_RESOLUTION_OP_TYPES as readonly string[]).includes(op.type) ||
    isReferenceConversion(op)
  );
}

/**
 * Whether `op` converts a relation's column between one reference and a list of them, either way,
 * or guards a switch no conversion makes (`requireEmpty`): each is run by the pre-resolution
 * executor as its statement list, before either apply route.
 */
export function isReferenceConversion(
  op: Operation
): op is ChangeColumnTypeOp & {
  conversion: "referenceList" | "referenceScalar" | "requireEmpty";
} {
  return op.type === "change_column_type" && op.conversion !== undefined;
}

/** A relation column's storage shape (`ColumnSpec.referenceShape`). */
export type ReferenceShape = NonNullable<ColumnSpec["referenceShape"]>;

/**
 * The change a relation's column makes from the shape it had to the shape it has: one id and a
 * list of them convert into each other; a switch to or from naming several collections converts
 * nothing and requires the column empty. `undefined` where either is unknown or they agree.
 */
export function conversionBetweenShapes(
  was: ReferenceShape | undefined,
  now: ReferenceShape | undefined
): NonNullable<ChangeColumnTypeOp["conversion"]> | undefined {
  if (was === undefined || now === undefined || was === now) return undefined;
  const bare = (shape: ReferenceShape) => shape === "one" || shape === "list";
  if (!bare(was) || !bare(now)) return "requireEmpty";
  return now === "list" ? "referenceList" : "referenceScalar";
}

/** Whether `op` converts a scalar column into the JSON list of references a relation keeps. */
export function isReferenceListConversion(
  op: Operation
): op is ChangeColumnTypeOp & { conversion: "referenceList" } {
  return op.type === "change_column_type" && op.conversion === "referenceList";
}

// True when a (drop_column, add_column) pair could plausibly be a rename
// because they target the same table. The rename detector then applies
// type-family compatibility to decide the suggested resolution.
export function isPotentialRenamePair(
  drop: DropColumnOp,
  add: AddColumnOp
): boolean {
  return drop.tableName === add.tableName;
}
