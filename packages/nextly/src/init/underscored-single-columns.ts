/**
 * Telling an operator that a Single's table still has a column an earlier release named with a
 * leading underscore.
 *
 * Earlier releases created a code-first Single's table with a private copy of the camel-to-snake
 * conversion that kept the underscore a leading capital produces, so a field `SiteTitle` became
 * the column `_site_title`. Every read and write has always addressed `site_title`
 * (`toSnakeCase`), so on such a database a read of the Single that takes the whole row fails,
 * naming a column the table does not have, and nothing says why. Where the development server
 * later re-synced the table, it added `site_title` beside the old column, and both now stand.
 *
 * A translated field is read from its translations table today, so its underscored column on the
 * main table is a leftover nothing reads (`stranded`). Nextly never wrote to it, so it normally
 * holds nothing, but the localisation upgrade matched only `site_title` and never looked at it,
 * and the development push plans to drop it as an undeclared column.
 *
 * So the operator is told at startup which columns, on which tables, and the name each is read
 * as. Reporting only; nothing here changes the database. It runs in the same bounded pass on the
 * initialized-boot path as the retired access rules' warning (`retired-access-rules`), and reads
 * only the catalog of the declared Singles' main tables, in one read, or nothing at all when no
 * declared Single has a column to compare.
 *
 * The same pair is named where `nextly migrate` refuses with drift and where the development
 * start asks to confirm a rename: {@link underscoredColumnHint} is the one line both print. A
 * stranded column is named wherever its drop is put to the data-loss consent, the development
 * push's and `nextly migrate`'s: {@link strandedDropReason} is the one reason both give.
 *
 * @module init/underscored-single-columns
 */

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { companionTableOf } from "../domains/i18n/migration/derive-companion-spec";
import { storesPerLanguage } from "../domains/i18n/per-language-storage";
import {
  type LaidOutEntity,
  translatableColumns,
} from "../domains/i18n/per-language-storage-layout";
import { toSnakeCase } from "../domains/schema/field-rules";
import { buildDesiredTableFromFields } from "../domains/schema/pipeline/diff/build-from-fields";
import { resolveSingleTableName } from "../domains/singles/services/resolve-single-table-name";
import type { SingleConfig } from "../singles/config/types";

/** What the check reads of a Single the configuration declares, its own or a plugin's. */
export type DeclaredSingle = Pick<
  SingleConfig,
  "slug" | "dbName" | "status" | "localized"
> & {
  /** Its fields as declared: the top-level names, and what the table builder reads. */
  fields?: readonly unknown[];
};

/** Each table's live column names, keyed and spelled as `liveColumnNames` gives them: lower case. */
export type LiveColumnNames = ReadonlyMap<string, ReadonlySet<string>>;

/** A column found under the name an earlier release gave it. */
export type UnderscoredSingleColumn = {
  /** The Single's main table, where the underscored column stands. */
  table: string;
  /** The field, as declared. */
  field: string;
  /** The column the field is read and written as today. */
  column: string;
  /** The name the earlier release gave it: `column` with a leading underscore. */
  underscored: string;
} & (
  | {
      /**
       * `fixable`: the field's column is on the main table and only the underscored name stands,
       * so renaming it is the whole repair. `conflict`: both names stand there, and which one
       * holds the values is the operator's to judge.
       */
      kind: "fixable" | "conflict";
    }
  | {
      /**
       * `stranded`: the field is translatable, so it is read from `translationsTable`, and the
       * underscored column the earlier release left on the main table was never moved there.
       * Nextly never wrote to that column, so it normally holds nothing; a value written there by
       * other means would be its only copy, which is why its drop is never agreed to blind.
       */
      kind: "stranded";
      translationsTable: string;
    }
);

/** A pair of columns on one table: the one the code reads, and the one standing in its place. */
export interface ColumnPair {
  table: string;
  /** The column the code reads, which the database lacks or a rename would make. */
  expected: string;
  /** The column the database has in its place. */
  standing: string;
}

/** The field names the earlier conversion gave a leading underscore: those starting with a capital. */
const CAPITAL_FIRST = /^[A-Z]/;

/** The prefix every Single's table name carries (`resolveSingleTableName` enforces it). */
const SINGLE_TABLE_PREFIX = "single_";

/**
 * A capital-first field compared, by where its column belongs today: on the Single's main table,
 * or, for a translated field, on its translations table.
 */
type ComparedColumn = { table: string; field: string; column: string } & (
  | { on: "main" }
  | { on: "translations"; translationsTable: string }
);

/** `column` as the earlier release named it. */
function underscoredNameOf(column: string): string {
  return `_${column}`;
}

/** Whether a declared field has a name to compare; only the top-level fields are asked. */
function isNamedField(field: unknown): field is { name: string } {
  return (
    typeof field === "object" &&
    field !== null &&
    "name" in field &&
    typeof field.name === "string"
  );
}

/**
 * Where a Single's columns belong today, lower case: those the push's own builder puts on its main
 * table, given the Single as the push gives it, and those its translations table holds, from the
 * one answer to which columns are translatable (`translatableColumns`, which the localisation
 * upgrade's `valuesKeptOnMain` reads too). A field that keeps no column on either table and the
 * system columns are then sorted by the rules that lay the tables out, not by rules of their own.
 */
function columnPlaces(
  table: string,
  single: DeclaredSingle,
  dialect: SupportedDialect
): { main: Set<string>; translatable: Set<string> } {
  try {
    const spec = buildDesiredTableFromFields(
      table,
      (single.fields ?? []) as unknown as Parameters<
        typeof buildDesiredTableFromFields
      >[1],
      dialect,
      {
        builtBy: "codeFirst",
        hasStatus: single.status === true,
        localized: storesPerLanguage(single),
      }
    );
    const entity: LaidOutEntity = {
      kind: "single",
      slug: single.slug,
      tableName: table,
      fields: (single.fields ?? []) as LaidOutEntity["fields"],
      localized: single.localized,
      status: single.status === true,
    };
    return {
      main: new Set(spec.columns.map(column => column.name.toLowerCase())),
      translatable: new Set(
        translatableColumns(entity, dialect).map(column => column.toLowerCase())
      ),
    };
  } catch {
    // A Single whose tables cannot be built is refused, naming why, by the push and the migration
    // that would build them. There is no table here to compare it with; the others still are.
    return { main: new Set(), translatable: new Set() };
  }
}

/**
 * The columns to compare: on each declared Single, each top-level field whose name starts with a
 * capital and whose column belongs on the main table today, or, failing that, on its translations
 * table. The builders are asked only for a Single with such a field.
 */
function comparedColumns(
  singles: readonly DeclaredSingle[],
  dialect: SupportedDialect
): ComparedColumn[] {
  return singles.flatMap(single => {
    const capitals = (single.fields ?? [])
      .filter(isNamedField)
      .filter(field => CAPITAL_FIRST.test(field.name));
    if (capitals.length === 0) return [];
    const table = resolveSingleTableName({
      slug: single.slug,
      dbName: single.dbName,
    });
    const places = columnPlaces(table, single, dialect);
    return capitals.flatMap(({ name }): ComparedColumn[] => {
      const column = toSnakeCase(name);
      // An underscored name today's table declares itself, such as the system column
      // `_revision` beside a field `Revision`, stands there by design.
      if (places.main.has(underscoredNameOf(column))) return [];
      if (places.main.has(column)) {
        return [{ table, field: name, column, on: "main" }];
      }
      return places.translatable.has(column)
        ? [
            {
              table,
              field: name,
              column,
              on: "translations",
              translationsTable: companionTableOf(table),
            },
          ]
        : [];
    });
  });
}

/**
 * Which declared Singles' columns stand under the name an earlier release gave them: `_c` on the
 * main table where the field is read as `c` there, alone (fixable) or beside `c` (a conflict), or
 * where it is read from the translations table (stranded).
 *
 * `readLiveColumns` is asked once, for every compared main table at the same time, and not at all
 * when nothing is compared: a site with no capital-first field that keeps a column pays nothing
 * for this at start. Only the declared Singles are compared. A Single made in the Schema Builder
 * is not in the configuration, and its names never had a capital.
 */
export async function findUnderscoredSingleColumns(
  singles: readonly DeclaredSingle[],
  dialect: SupportedDialect,
  readLiveColumns: (tables: string[]) => Promise<LiveColumnNames>
): Promise<UnderscoredSingleColumn[]> {
  const compared = comparedColumns(singles, dialect);
  if (compared.length === 0) return [];
  const live = await readLiveColumns([
    ...new Set(compared.map(entry => entry.table)),
  ]);
  return compared.flatMap((entry): UnderscoredSingleColumn[] => {
    // A table the database does not have holds no column to rename; what reads it fails for that
    // reason and says so.
    const columns = live.get(entry.table.toLowerCase());
    const underscored = underscoredNameOf(entry.column);
    if (columns === undefined || !columns.has(underscored)) return [];
    const found = {
      table: entry.table,
      field: entry.field,
      column: entry.column,
      underscored,
    };
    return entry.on === "translations"
      ? [
          {
            ...found,
            kind: "stranded",
            translationsTable: entry.translationsTable,
          },
        ]
      : [
          {
            ...found,
            kind: columns.has(entry.column) ? "conflict" : "fixable",
          },
        ];
  });
}

/**
 * The startup warning: each column found, the field it belongs to and the name it is read as,
 * with what to do. A column standing alone under the old name is renamed to the name read; where
 * both names stand, no rename can be made, so the operator keeps the values and removes the other.
 */
export function formatUnderscoredSingleColumnsWarning(
  found: readonly UnderscoredSingleColumn[]
): string {
  const fixable = found.filter(entry => entry.kind === "fixable");
  const conflicts = found.filter(entry => entry.kind === "conflict");
  const readAs = (entry: UnderscoredSingleColumn): string =>
    `(field "${entry.field}"; read as ${entry.column})`;
  const lines = [
    "[nextly] A Single's table has a column an earlier release named with a leading underscore. This version of Nextly reads it without one.",
  ];
  if (fixable.length > 0) {
    lines.push(
      "",
      ...fixable.map(
        entry => `  ${entry.table}.${entry.underscored}  ${readAs(entry)}`
      ),
      "",
      '  Reads of these Singles fail until each column is renamed to the name shown after "read as".',
      "  Back up the database before you rename one. A future release renames them automatically,",
      "  under the migration lock."
    );
  }
  if (conflicts.length > 0) {
    lines.push(
      "",
      ...conflicts.map(
        entry =>
          `  ${entry.table}.${entry.column} and ${entry.table}.${entry.underscored} both exist  ${readAs(entry)}`
      ),
      "",
      "  Only the name without the underscore is read and written. Keep the column that",
      "  holds your values, under that name, and remove the other: no rename can be made while",
      "  both exist."
    );
  }
  // A translated field's leftover: named with where the field is read from, and what to check
  // before its drop is agreed to. Nextly never wrote to the column, so nothing here claims values.
  const stranded = found.filter(
    (entry): entry is Extract<UnderscoredSingleColumn, { kind: "stranded" }> =>
      entry.kind === "stranded"
  );
  if (stranded.length > 0) {
    lines.push(
      "",
      ...stranded.map(
        entry =>
          `  ${entry.table}.${entry.underscored}  (field "${entry.field}"; read from ${entry.translationsTable}.${entry.column})`
      ),
      "",
      "  These fields are translated, so each is read from its translations table instead.",
      "  Each column shown was created on the main table by an earlier release, under the wrong name.",
      "  Nextly never wrote to it, so it normally holds nothing: check it for values written by",
      "  other means before agreeing to drop it. A future release moves any value it holds and",
      "  removes it, under the migration lock."
    );
  }
  lines.push("", "  Nothing was changed.");
  return lines.join("\n");
}

/**
 * What a data-loss judgement prints beside a planned drop of a stranded column (a declared
 * Single's translated field, read from its translations table, whose underscored column an
 * earlier release made on the main table), or undefined for any other column. The development
 * push's prompt and refusal and `nextly migrate`'s ask it of each column a change drops, so both
 * give the same reason; it is derived from the start check's own comparison, and needs no read:
 * a drop being planned is what shows the column stands. Built on its first question, so a run
 * that drops nothing builds no table. `singles` absent, as a configuration declaring none gives
 * it, is no Single: every column gets no reason.
 */
export function strandedDropReason(
  singles: readonly DeclaredSingle[] | undefined,
  dialect: SupportedDialect
): (table: string, column: string) => string | undefined {
  let byColumn:
    | Map<string, ComparedColumn & { on: "translations" }>
    | undefined;
  return (table, column) => {
    byColumn ??= new Map(
      comparedColumns(singles ?? [], dialect).flatMap(entry =>
        entry.on === "translations"
          ? [
              [
                `${entry.table}.${underscoredNameOf(entry.column)}`.toLowerCase(),
                entry,
              ] as const,
            ]
          : []
      )
    );
    const entry = byColumn.get(`${table}.${column}`.toLowerCase());
    return entry === undefined
      ? undefined
      : `an earlier release created it under the wrong name for the field "${entry.field}", which is read from ${entry.translationsTable}.${entry.column}. Nextly never wrote to it, so it normally holds nothing, but check it for values written by other means first`;
  };
}

/**
 * The one line naming a pair as a Single's column an earlier release named with a leading
 * underscore, or undefined for any other pair. `nextly migrate`'s drift refusal asks it of each
 * column absent from a table beside each column present on it, and the development start's
 * confirmation message of each rename it would have asked about, so both say it in the same words.
 */
export function underscoredColumnHint(pair: ColumnPair): string | undefined {
  if (!pair.table.startsWith(SINGLE_TABLE_PREFIX)) return undefined;
  if (
    pair.standing.toLowerCase() !==
    underscoredNameOf(pair.expected).toLowerCase()
  ) {
    return undefined;
  }
  return `Hint: ${pair.table}.${pair.standing} is the column ${pair.expected} as an earlier release named it, with a leading underscore. Rename it to ${pair.expected}.`;
}
