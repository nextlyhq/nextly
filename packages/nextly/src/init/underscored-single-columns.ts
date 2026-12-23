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
 * So the operator is told at startup which columns, on which tables, and the name each is read
 * as. Reporting only; nothing here changes the database. It runs in the same bounded pass on the
 * initialized-boot path as the retired access rules' warning (`retired-access-rules`), and reads
 * only the catalog of the declared Singles' own tables, in one read, or nothing at all when no
 * declared Single has a column to compare.
 *
 * The same pair is named where `nextly migrate` refuses with drift and where the development
 * start asks to confirm a rename: {@link underscoredColumnHint} is the one line both print.
 *
 * @module init/underscored-single-columns
 */

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { storesPerLanguage } from "../domains/i18n/per-language-storage";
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
export interface UnderscoredSingleColumn {
  /** The Single's main table. */
  table: string;
  /** The field, as declared. */
  field: string;
  /** The column the field is read and written as today. */
  column: string;
  /** The name the earlier release gave it: `column` with a leading underscore. */
  underscored: string;
  /**
   * `fixable`: only the underscored name stands, so renaming it is the whole repair.
   * `conflict`: both names stand, and which one holds the values is the operator's to judge.
   */
  kind: "fixable" | "conflict";
}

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

/** A capital-first field whose column today's builder puts on its Single's main table. */
interface ComparedColumn {
  table: string;
  field: string;
  column: string;
}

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
 * The columns today's builder puts on a Single's main table, lower case: the push's own builder,
 * given the Single as the push gives it, so the columns compared are the ones a read addresses.
 * A translated field (its column is on the translations table), a field that keeps no column on
 * the row and the system columns are then sorted by the rules that lay the table out, not by
 * rules of their own here.
 */
function mainTableColumns(
  table: string,
  single: DeclaredSingle,
  dialect: SupportedDialect
): Set<string> {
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
    return new Set(spec.columns.map(column => column.name.toLowerCase()));
  } catch {
    // A Single whose table cannot be built is refused, naming why, by the push and the migration
    // that would build it. There is no table here to compare it with; the others still are.
    return new Set();
  }
}

/**
 * The columns to compare: on each declared Single's main table, each top-level field whose name
 * starts with a capital and whose column today's builder puts there. The builder is asked only
 * for a Single with such a field.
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
    const onMain = mainTableColumns(table, single, dialect);
    return capitals.flatMap(({ name }): ComparedColumn[] => {
      const column = toSnakeCase(name);
      // An underscored name today's table declares itself, such as the system column
      // `_revision` beside a field `Revision`, stands there by design.
      return onMain.has(column) && !onMain.has(underscoredNameOf(column))
        ? [{ table, field: name, column }]
        : [];
    });
  });
}

/**
 * Which declared Singles' columns stand under the name an earlier release gave them: `_c` where
 * the field is read as `c`, alone (fixable) or beside `c` (a conflict).
 *
 * `readLiveColumns` is asked once, for every compared table at the same time, and not at all when
 * nothing is compared: a site with no capital-first field on a Single's main table pays nothing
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
    return [
      {
        ...entry,
        underscored,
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
  lines.push("", "  Nothing was changed.");
  return lines.join("\n");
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
