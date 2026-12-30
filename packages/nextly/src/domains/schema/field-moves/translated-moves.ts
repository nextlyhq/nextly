/**
 * The statements of a move of text kept for each language: each language's text moves in the
 * entity's translations table, row by row, between the field's own column there and its group's
 * column (the group's text, kept beside its structure on the entity's own row), and the structure
 * on the row is made where a language's text needs it to be read.
 *
 * In the order a move's file runs them, across all its moves: the stops, before anything changes
 * (`stops`); the copies (`copies`), after any column the destination needs is added; the arrival
 * stops (`arrivals`), which stop the run where a text did not arrive; and only then the clears of
 * the place it left (`clears`), before any column the source no longer needs is dropped. The ADDs
 * and DROPs of the translations table's columns are the file's own, one per column per save.
 *
 * What a read needs, which the statements keep:
 * - a group's text is read only where its structure on the row is an object, so the structure is
 *   made, inside nested groups too, for each entry where a language has text to carry there;
 * - a language with no text keeps its group's column SQL NULL, never an empty object, as the
 *   application itself stores it;
 * - a value left in the structure itself (an earlier write's) is read after every language, so on
 *   the way out of a group it is carried to the default language's row where that one is blank,
 *   and a run that would leave one with no such row to hold it stops instead.
 *
 * @module domains/schema/field-moves/translated-moves
 */
import type { FieldDefinition } from "../../../schemas/dynamic-collections";
import { isJsonFieldType } from "../../collections/services/collection-utils";
import { ddlType } from "../../i18n/migration/ddl-types";
import { deriveCompanionTableSpec } from "../../i18n/migration/derive-companion-spec";
import { fieldToLocalizedColumnSpec } from "../../i18n/migration/field-to-column-spec";
import { quoteIdent } from "../pipeline/sql-templates/identifier-quoting";
import {
  classifyFieldKind,
  isTextStorageKind,
  type ColumnOrigin,
  type SupportedDialect,
} from "../services/field-column-descriptor";

import type { PlannedMove, StoragePlace } from "./check-move";
import {
  type MoveColumn,
  type MoveJson,
  moveJsonOf,
  stopWhereAnyRow,
  unkeptValuesStop,
} from "./move-statements";

/** The tables one entity's move runs on. */
export interface TranslatedMoveTables {
  dialect: SupportedDialect;
  /** The entity's own table, which keeps each group's structure. */
  main: string;
  /** Its translations table: one row per entry (`_parent`) and language (`_locale`). */
  locales: string;
  /** The default language, whose row takes a value left in a group's structure on the way out. */
  defaultLocale?: string;
  /**
   * Whether each language's row carries its own `_status`: a default language's row the move adds
   * takes the entry's state, as the rows seeded for a translations table do.
   */
  status?: boolean;
}

/** One move's statements, in the parts a file orders across all its moves. */
export interface TranslatedMoveStatements {
  stops: string[];
  copies: string[];
  arrivals: string[];
  clears: string[];
}

/** What one move's statements are written with: the tables, the JSON functions, the quoting. */
interface Spelling {
  tables: TranslatedMoveTables;
  json: MoveJson;
  q: (name: string) => string;
  /** The translations table, quoted. */
  l: string;
  /** The entity's own table, quoted. */
  t: string;
  /** A translations row's entry on the entity's own table. */
  onRow: string;
}

function spellingOf(tables: TranslatedMoveTables): Spelling {
  const q = (name: string) => quoteIdent(name, tables.dialect);
  const l = q(tables.locales);
  const t = q(tables.main);
  return {
    tables,
    json: moveJsonOf(tables.dialect),
    q,
    l,
    t,
    onRow: `${l}.${q("_parent")} = ${t}.${q("id")}`,
  };
}

/**
 * Where a translations row holds text at `place`, and where that text is not blank (an empty
 * string): blank text is what a language that has said nothing holds, so only text that is not
 * blank needs a structure made for it, and must arrive.
 */
/**
 * Whether a column of `target`'s holds text, and so can hold it blank: a date's or a number's
 * compares with no text on PostgreSQL.
 */
function blankable(target: MoveColumn): boolean {
  return (
    isTextStorageKind(target.kind) ||
    (target.kind === "json" && !/^jsonb?$/i.test(target.columnType))
  );
}

function textAt(
  s: Spelling,
  place: StoragePlace,
  target: MoveColumn
): { holds: string; filled: string; asJson: string } {
  const column = `${s.l}.${s.q(place.column)}`;
  if (place.kind === "column") {
    return {
      holds: `${column} IS NOT NULL`,
      filled: blankable(target)
        ? `${column} IS NOT NULL AND ${column} <> ''`
        : `${column} IS NOT NULL`,
      asJson: s.json.toJson(column, target),
    };
  }
  // Blank is judged on the text read, whatever the value is: a JSON value read as JSON compares with
  // no text on PostgreSQL.
  const read = s.json.fromJson(column, place.keys, { ...target, kind: "text" });
  return {
    holds: s.json.holds(column, place.keys),
    filled: `${s.json.holds(column, place.keys)} AND ${read} <> ''`,
    asJson: s.json.valueAt(column, place.keys),
  };
}

/**
 * The statements of one move of text kept for each language, from `move.from` to `move.to`, each a
 * place in the translations table: a field's own column, or a key in its group's column. `target`
 * is the type the text is read as where it goes (the destination column's on the way out of a
 * group, which bounds what it keeps).
 */
export function translatedMoveStatements(
  move: { from: StoragePlace; to: StoragePlace },
  tables: TranslatedMoveTables,
  target: MoveColumn
): TranslatedMoveStatements {
  const s = spellingOf(tables);
  const source = textAt(s, move.from, target);
  const into =
    move.to.kind === "json"
      ? intoGroup(s, move.to, source)
      : { copies: [], arrivals: [] };
  const outOf =
    move.to.kind === "column"
      ? outOfGroup(s, move, move.to, source, target)
      : { stops: [], copies: [], arrivals: [] };
  return {
    stops: [...outOf.stops, ...leftoverStop(s, move)],
    copies: [
      ...into.copies,
      ...outOf.copies,
      ...leftoverCarried(s, move, target),
    ],
    arrivals: [...into.arrivals, ...outOf.arrivals],
    clears: clearsOf(s, move),
  };
}

/**
 * Into a group's column, from a field's own column or another group's: a key the group holds from
 * an earlier field is cleared first (on the row, and in each language with nothing to carry), the
 * structure is made where a language has text, and each language's text is set at the key.
 */
function intoGroup(
  s: Spelling,
  to: Extract<StoragePlace, { kind: "json" }>,
  source: { holds: string; filled: string; asJson: string }
): { copies: string[]; arrivals: string[] } {
  const { json, q, l, t, onRow } = s;
  const onMain = `${t}.${q(to.column)}`;
  const inLocales = `${l}.${q(to.column)}`;
  // The entries where some language has text to carry: the ones whose structure must be read.
  const anyText = `EXISTS (SELECT 1 FROM ${l} WHERE ${onRow} AND ${source.filled})`;
  // Each object the key sits in: the group's column itself, then each group nested in it.
  const paths = to.keys.slice(0, -1).map((_, at) => to.keys.slice(0, at + 1));
  const copies = [
    // A key an earlier field left: on the row, where it would be read after every language.
    `UPDATE ${t} SET ${q(to.column)} = ${json.remove(onMain, to.keys)} WHERE ${json.hasKey(onMain, to.keys)};`,
    // And in a language with nothing to carry, where it would show as the moved field's text.
    `UPDATE ${l} SET ${q(to.column)} = ${json.remove(inLocales, to.keys)} WHERE NOT (COALESCE(${source.holds}, FALSE)) AND ${json.hasKey(inLocales, to.keys)};`,
    // The structure, where a language has text: a group whose structure is not an object is
    // read as nothing in every language.
    `UPDATE ${t} SET ${q(to.column)} = ${json.emptyObject} WHERE ${onMain} IS NULL AND ${anyText};`,
    ...paths.map(
      path =>
        `UPDATE ${t} SET ${q(to.column)} = ${json.set(onMain, path, json.emptyObject)} WHERE ${anyText} AND NOT (COALESCE(${json.isObject(onMain, path)}, FALSE));`
    ),
    // The objects the key sits in, in each language with text to carry.
    ...paths.map(
      path =>
        `UPDATE ${l} SET ${q(to.column)} = ${json.set(inLocales, path, json.emptyObject)} WHERE ${source.filled} AND NOT (COALESCE(${json.isObject(inLocales, path)}, FALSE));`
    ),
    // The text itself. A blank one is carried only into a column already holding the group's
    // text in that language: elsewhere it stays NULL, which reads the same, as the application
    // stores a language that has said nothing.
    `UPDATE ${l} SET ${q(to.column)} = ${json.set(inLocales, to.keys, source.asJson)} WHERE ${source.filled} OR (${source.holds} AND ${inLocales} IS NOT NULL);`,
  ];
  const structureRead = [
    onMain,
    ...paths.map(path => json.isObject(onMain, path)),
  ];
  const arrivals = stopWhereAnyRow(
    s.tables.dialect,
    {
      guard: `nextly_unmoved_${to.column}_${to.keys.join("_")}`,
      reason: `text_did_not_arrive_at_${to.keys.join("_")}`,
    },
    `SELECT 1 FROM ${l} JOIN ${t} ON ${onRow} WHERE ${source.filled} AND (NOT (COALESCE(${json.hasKey(inLocales, to.keys)}, FALSE)) OR ${onMain} IS NULL${
      paths.length > 0
        ? ` OR NOT (${structureRead
            .slice(1)
            .map(test => `COALESCE(${test}, FALSE)`)
            .join(" AND ")})`
        : ""
    })`
  );
  return { copies, arrivals };
}

/**
 * Out of a group's column into a field's own: a value the field's column would cut or change stops
 * the run first, then each language's text is read into the column, which a language with none
 * holds as NULL.
 */
function outOfGroup(
  s: Spelling,
  move: { from: StoragePlace; to: StoragePlace },
  to: Extract<StoragePlace, { kind: "column" }>,
  source: { holds: string; filled: string },
  target: MoveColumn
): { stops: string[]; copies: string[]; arrivals: string[] } {
  if (move.from.kind !== "json") return { stops: [], copies: [], arrivals: [] };
  const { json, q, l } = s;
  const from = move.from;
  const inLocales = `${l}.${q(from.column)}`;
  const stops = unkeptValuesStop(
    { ...target, table: s.tables.locales },
    l,
    from,
    to.column
  );
  const copies = [
    `UPDATE ${l} SET ${q(to.column)} = ${json.fromJson(inLocales, from.keys, target)} WHERE ${source.holds};`,
    // A column already there (one an earlier save left) holds nothing the group does not.
    `UPDATE ${l} SET ${q(to.column)} = NULL WHERE NOT (COALESCE(${source.holds}, FALSE));`,
  ];
  const arrivals = stopWhereAnyRow(
    s.tables.dialect,
    {
      guard: `nextly_unmoved_${to.column}`,
      reason: `text_did_not_arrive_at_${to.column}`,
    },
    `SELECT 1 FROM ${l} WHERE ${source.holds} AND ${l}.${q(to.column)} IS NULL`
  );
  return { stops, copies, arrivals };
}

/**
 * The stop of a move out of a group, where the config names no default language, over an entry
 * whose group's own value still holds text for the field: nothing says whose that text is.
 * Among the stops, before the file changes anything, which on MySQL commits each schema statement
 * as it runs.
 */
function leftoverStop(
  s: Spelling,
  move: { from: StoragePlace; to: StoragePlace }
): string[] {
  if (move.from.kind !== "json" || move.to.kind !== "column") return [];
  if (s.tables.defaultLocale !== undefined) return [];
  const { json, q, t, tables } = s;
  const from = move.from;
  const leftover = json.holds(`${t}.${q(from.column)}`, from.keys);
  return stopWhereAnyRow(
    tables.dialect,
    {
      guard: `nextly_leftover_${from.column}_${from.keys.join("_")}`,
      reason: `no_default_language_for_${from.keys.join("_")}`,
    },
    `SELECT 1 FROM ${t} WHERE ${leftover}`
  );
}

/**
 * A value left in the source group's structure on the row, which a read takes after every
 * language: between two groups it moves to the same key of the destination's structure; out of a
 * group it goes to the default language's row where that one is blank, the row added for an entry
 * that has none, as a read took the value as that language's. Where the config names no default
 * language, nothing says whose it is, and the run stops before changing anything else.
 */
function leftoverCarried(
  s: Spelling,
  move: { from: StoragePlace; to: StoragePlace },
  target: MoveColumn
): string[] {
  if (move.from.kind !== "json") return [];
  const { json, q, l, t, tables } = s;
  const from = move.from;
  const onMain = `${t}.${q(from.column)}`;
  const leftover = json.holds(onMain, from.keys);
  if (move.to.kind === "json") {
    const to = move.to;
    return [
      `UPDATE ${t} SET ${q(to.column)} = ${json.set(`${t}.${q(to.column)}`, to.keys, json.valueAt(onMain, from.keys))} WHERE ${leftover};`,
    ];
  }
  const to = move.to;
  const defaultRow = (locale: string) =>
    `${l}.${q("_locale")} = '${locale.replace(/'/g, "''")}'`;
  // With no default language, the run stopped already where such text is there (`leftoverStop`).
  if (tables.defaultLocale === undefined) return [];
  const locale = tables.defaultLocale;
  const literal = `'${locale.replace(/'/g, "''")}'`;
  // Read as the field's own column takes it, as its copy from the group reads each language's.
  const value = json.fromJson(onMain, from.keys, target);
  const dest = `${l}.${q(to.column)}`;
  const blank = blankable(target)
    ? `(${dest} IS NULL OR ${dest} = '')`
    : `${dest} IS NULL`;
  // The entry's state where each language keeps its own, as a seeded row takes it; the column's
  // default where the entry's is not there.
  const status = tables.status === true;
  return [
    `UPDATE ${l} SET ${q(to.column)} = (SELECT ${value} FROM ${t} WHERE ${s.onRow}) WHERE ${defaultRow(locale)} AND ${blank} AND EXISTS (SELECT 1 FROM ${t} WHERE ${s.onRow} AND ${leftover});`,
    `INSERT INTO ${l} (${q("_parent")}, ${q("_locale")}, ${q(to.column)}${status ? `, ${q("_status")}` : ""}) SELECT ${t}.${q("id")}, ${literal}, ${value}${status ? `, COALESCE(${t}.${q("status")}, 'draft')` : ""} FROM ${t} WHERE ${leftover} AND NOT EXISTS (SELECT 1 FROM ${l} WHERE ${s.onRow} AND ${defaultRow(locale)});`,
  ];
}

/**
 * The clears of the place a move left, once every text has arrived: a key out of a group's column
 * in each language and out of its structure on the row, each group it sat in that a language holds
 * nothing in any more, and a group's column left holding no text in a language set back to NULL.
 * A field's own column is dropped by the file instead.
 */
function clearsOf(
  s: Spelling,
  move: { from: StoragePlace; to: StoragePlace }
): string[] {
  if (move.from.kind !== "json") return [];
  const { json, q, l, t } = s;
  const from = move.from;
  const inLocales = `${l}.${q(from.column)}`;
  const onMain = `${t}.${q(from.column)}`;
  // Each group the key sat in, innermost first: one a language holds nothing in any more is no
  // text of that language's, and goes, so a column left holding none reads as NULL.
  const parents = from.keys
    .slice(0, -1)
    .map((_, at) => from.keys.slice(0, at + 1))
    .reverse();
  return [
    `UPDATE ${l} SET ${q(from.column)} = ${json.remove(inLocales, from.keys)} WHERE ${json.hasKey(inLocales, from.keys)};`,
    `UPDATE ${t} SET ${q(from.column)} = ${json.remove(onMain, from.keys)} WHERE ${json.hasKey(onMain, from.keys)};`,
    ...parents.map(
      path =>
        `UPDATE ${l} SET ${q(from.column)} = ${json.remove(inLocales, path)} WHERE ${json.isEmptyObject(inLocales, path)};`
    ),
    `UPDATE ${l} SET ${q(from.column)} = NULL WHERE ${json.isEmptyObject(inLocales, [])};`,
  ];
}

/** What a save's moves of text kept for each language need of their entity. */
export interface TranslatedEntity {
  slug: string;
  table: string;
  dialect: SupportedDialect;
  builtBy: ColumnOrigin;
  /** The default language, or none where the config names none (`leftoverCarried`). */
  defaultLocale?: string;
  /** Whether its translations rows carry a status of their own (Draft/Published). */
  status: boolean;
}

/** A save's moves of text kept for each language, as its migration file carries them. */
export interface PlacedTranslatedMoves {
  up: { stops: string[]; first: string[] };
  down: { stops: string[]; first: string[] };
  /** The translations table's columns the way up adds, for the destinations. */
  added: string[];
  /** The ones it drops, the sources the moves leave with no text. */
  dropped: string[];
}

/**
 * Every move of text kept for each language in one save, both ways, in the order a file runs them
 * across all of them: the stops; then the translations table's columns the destinations need,
 * each added once; every copy; every arrival stop; every clear; and the columns the sources no
 * longer need, each dropped once. Which columns the table has before and after is its own spec's
 * answer (`deriveCompanionTableSpec`), so the file adds and drops exactly what the definitions say,
 * typed as that table types them.
 */
export function placeTranslatedMoves(
  moves: readonly PlannedMove[],
  fields: {
    before: readonly FieldDefinition[];
    after: readonly FieldDefinition[];
  },
  entity: TranslatedEntity
): PlacedTranslatedMoves {
  const columnsOf = (list: readonly FieldDefinition[]) =>
    new Map(
      (
        deriveCompanionTableSpec({
          slug: entity.slug,
          dbName: entity.table,
          fields: [...list],
          dialect: entity.dialect,
          // Only which columns the table has is read, which no language decides; where the config
          // names none, as the generator derives the table then.
          defaultLocale: entity.defaultLocale ?? "en",
          collectionLocalized: true,
          status: entity.status,
          builtBy: entity.builtBy,
        })?.columns ?? []
      ).map(column => [column.name, column])
    );
  const before = columnsOf(fields.before);
  const after = columnsOf(fields.after);
  const tables: TranslatedMoveTables = {
    dialect: entity.dialect,
    main: entity.table,
    locales: `${entity.table}_locales`,
    ...(entity.defaultLocale === undefined
      ? {}
      : { defaultLocale: entity.defaultLocale }),
    status: entity.status,
  };
  const q = (name: string) => quoteIdent(name, entity.dialect);
  const l = q(tables.locales);
  // The columns among `named` the table has on one side and not the other.
  const changed = (
    from: ReadonlyMap<string, unknown>,
    to: ReadonlyMap<string, unknown>,
    named: readonly string[]
  ) => [...new Set(named)].filter(name => to.has(name) && !from.has(name));
  const places = moves.flatMap(move => [move.from.column, move.to.column]);
  const added = changed(before, after, places);
  const dropped = changed(after, before, places);
  const adds = (names: readonly string[], spec: typeof before) =>
    names.flatMap(name => {
      const column = spec.get(name);
      return column
        ? [
            `ALTER TABLE ${l} ADD COLUMN ${q(name)} ${ddlType(column, entity.dialect)};`,
          ]
        : [];
    });
  const drops = (names: readonly string[]) =>
    names.map(name => `ALTER TABLE ${l} DROP COLUMN ${q(name)};`);
  const way = (forth: boolean) => {
    const each = moves.map(move =>
      translatedMoveStatements(
        forth ? move : { from: move.to, to: move.from },
        tables,
        targetOf(move.field, tables, entity.builtBy)
      )
    );
    return {
      stops: each.flatMap(statements => statements.stops),
      first: [
        ...(forth ? adds(added, after) : adds(dropped, before)),
        ...each.flatMap(statements => statements.copies),
        ...each.flatMap(statements => statements.arrivals),
        ...each.flatMap(statements => statements.clears),
        ...(forth ? drops(dropped) : drops(added)),
      ],
    };
  };
  return { up: way(true), down: way(false), added, dropped };
}

/**
 * The type a moved field's text is read as: its own column in the translations table, as that
 * table types it (a MySQL VARCHAR there bounds what a value out of a group may hold).
 */
function targetOf(
  field: FieldDefinition,
  tables: TranslatedMoveTables,
  builtBy: ColumnOrigin
): MoveColumn {
  const column = fieldToLocalizedColumnSpec(field, tables.dialect, builtBy);
  return {
    table: tables.locales,
    dialect: tables.dialect,
    // What the value is, as an entry's write stores it (`isJsonFieldType`): a rich text is JSON
    // kept in a text column, so it arrives in a group as the object it is, and leaves as its text.
    kind: isJsonFieldType(field.type, field)
      ? "json"
      : classifyFieldKind(field, builtBy),
    columnType: column
      ? ddlType(column, tables.dialect)
      : ddlType({ name: "", kind: "text" }, tables.dialect),
    ...(column?.precision !== undefined ? { precision: column.precision } : {}),
    ...(column?.scale !== undefined ? { scale: column.scale } : {}),
  };
}
