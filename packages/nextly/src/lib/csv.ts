/**
 * Writing CSV: a cell quoted and guarded against being read as a formula, a
 * row of cells as one record, and the byte-order mark a file starts with.
 *
 * A spreadsheet that opens a CSV runs a cell starting `=`, `+`, `-` or `@` as
 * a formula, and some also do for a leading tab, carriage return or line
 * feed, for the full-width forms of the four, and for `|` and `%` (old DDE
 * and macro forms). An importer that trims a cell first would also run one
 * behind spaces. An export's values are written by people and programs (an
 * entry titled `=HYPERLINK(…)`), so every cell is guarded, following OWASP's
 * advice (https://owasp.org/www-community/attacks/CSV_Injection): a cell whose
 * first character, or whose first after any leading spaces and control
 * characters, is one of those gets a leading apostrophe, and then every cell
 * is quoted with its own quotes doubled, so a separator or a line break inside
 * a value never starts a new cell or record.
 *
 * The guard changes the value: the apostrophe stays in the data. An export
 * whose reader needs the exact text offers another format, such as JSON.
 *
 * Internal to the package: no public entry point exports it.
 *
 * @module lib/csv
 */

/**
 * A UTF-8 byte-order mark, written once at the start of a CSV file, so a
 * spreadsheet opens accented and non-Latin text as written.
 */
export const BYTE_ORDER_MARK = "\uFEFF";

/**
 * The first characters that make a spreadsheet read a cell as a formula:
 * the four operators, their full-width forms, `|` and `%`, and a leading
 * tab, carriage return or line feed.
 */
const FORMULA_TRIGGERS: ReadonlySet<string> = new Set([
  "=",
  "+",
  "-",
  "@",
  "\uFF1D", // ＝
  "\uFF0B", // ＋
  "\uFF0D", // －
  "\uFF20", // ＠
  "|",
  "%",
  "\t",
  "\r",
  "\n",
]);

/** Whether `char` is a space or a control character, which an importer may trim. */
function trimmable(char: string): boolean {
  const code = char.charCodeAt(0);
  return code <= 0x20 || code === 0x7f || /\s/.test(char);
}

/**
 * Whether a cell could start a formula: by its first character, or by its
 * first once leading spaces and control characters are trimmed.
 */
function startsFormula(raw: string): boolean {
  let start = 0;
  while (start < raw.length && trimmable(raw[start])) start += 1;
  const trimmed = raw.slice(start);
  return (
    (raw.length > 0 && FORMULA_TRIGGERS.has(raw[0])) ||
    (trimmed.length > 0 && FORMULA_TRIGGERS.has(trimmed[0]))
  );
}

/**
 * One CSV cell: guarded with a leading apostrophe where it could start a
 * formula, then quoted, with its own quotes doubled. `null` and `undefined`
 * are an empty cell.
 */
export function csvCell(value: string | null | undefined): string {
  const raw = value ?? "";
  const guarded = startsFormula(raw) ? `'${raw}` : raw;
  return `"${guarded.replaceAll('"', '""')}"`;
}

/** The end of every CSV record (RFC 4180). */
const RECORD_END = "\r\n";

/** Cells as one CSV record, with its line end. */
export function csvRow(cells: readonly (string | null | undefined)[]): string {
  return `${cells.map(csvCell).join(",")}${RECORD_END}`;
}
